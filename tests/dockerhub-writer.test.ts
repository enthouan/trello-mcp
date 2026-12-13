import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { copyImage } from "../scripts/dockerhub.js";

const identity = {
  version: "12.0.3",
  revision: "c".repeat(40),
  digest: `sha256:${"a".repeat(64)}`,
};
const destination = "docker.io/enthouan/trello-mcp";
const expression = (value: string) => `$${`{{ ${value} }}`}`;
const workflow = (filename: string) =>
  parse(
    readFileSync(
      new URL(`../.github/workflows/${filename}`, import.meta.url),
      "utf8",
    ),
  );

describe("Docker Hub writer", () => {
  it.each([
    [identity.version, "success"],
    ["latest", "success"],
    [identity.version, "login denied"],
    [identity.version, "guard failed"],
    ["latest", "uncertain write"],
  ] as const)(
    "copies the pinned graph to %s with isolated credentials (%s)",
    async (tag, outcome) => {
      const root = mkdtempSync(join(tmpdir(), "test-regctl-"));
      const token = "test-only-token";
      const env = {
        PATH: "/usr/bin",
        DOCKERHUB_USERNAME: "enthouan",
        DOCKERHUB_TOKEN: token,
        DOCKERHUB_CONFIRMED_REPOSITORY: destination,
        DOCKERHUB_TEMP: root,
        GITHUB_TOKEN: "unrelated",
        DOCKER_CONFIG: "inherited",
      };
      let directory = "";
      const order: string[] = [];
      const run = vi.fn(
        (
          file: string,
          args: string[],
          child: NodeJS.ProcessEnv,
          input?: string | Buffer,
        ) => {
          order.push(args[0] ?? "");
          expect(file).toBe(join(root, "regctl"));
          directory = child.HOME ?? "";
          expect(directory.startsWith(join(root, "auth-"))).toBe(true);
          expect(statSync(directory).mode & 0o777).toBe(0o700);
          expect(child).toEqual({
            HOME: directory,
            PATH: env.PATH,
            DOCKER_CONFIG: directory,
            REGCTL_CONFIG: join(directory, "regctl.json"),
          });
          expect(args.join(" ")).not.toContain(token);
          expect(input).toBe(args[0] === "registry" ? token : undefined);
          if (args[0] === "registry") {
            expect(args).toEqual([
              "registry",
              "login",
              "docker.io",
              "--user",
              "enthouan",
              "--pass-stdin",
            ]);
            return outcome !== "login denied";
          }
          if (args[0] === "image") {
            expect(args).toEqual([
              "image",
              "copy",
              "--force-recursive",
              `ghcr.io/enthouan/trello-mcp@${identity.digest}`,
              `${destination}:${tag}`,
            ]);
            return outcome !== "uncertain write";
          }
          expect(args).toEqual([
            "config",
            "set",
            "--docker-cred=false",
            "--docker-cert=false",
          ]);
          return true;
        },
      );
      try {
        const result = copyImage(
          identity.digest,
          tag,
          env,
          async () => {
            order.push("guard");
            if (outcome === "guard failed")
              throw new Error("destination changed");
          },
          run,
        );
        if (outcome === "login denied" || outcome === "guard failed") {
          await expect(result).rejects.toThrow(
            outcome === "login denied"
              ? "Docker Hub login failed"
              : "destination changed",
          );
          expect(order).not.toContain("image");
        } else {
          expect(await result).toBe(outcome === "success");
          expect(order).toEqual(["config", "registry", "guard", "image"]);
        }
        expect(existsSync(directory)).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("requires canonical confirmation, publisher account and an exact or latest tag before login", async () => {
    const run = vi.fn();
    const env = {
      DOCKERHUB_CONFIRMED_REPOSITORY: destination,
      DOCKERHUB_USERNAME: "enthouan",
      DOCKERHUB_TOKEN: "test",
      DOCKERHUB_TEMP: tmpdir(),
    };
    for (const [tag, fields, message] of [
      ["1.2", {}, "Unexpected Docker Hub tag"],
      [
        identity.version,
        { DOCKERHUB_USERNAME: "other" },
        "Configure the Docker Hub publisher",
      ],
      [
        identity.version,
        { DOCKERHUB_CONFIRMED_REPOSITORY: "wrong" },
        `Set DOCKERHUB_CONFIRMED_REPOSITORY to ${destination} in the dockerhub environment`,
      ],
    ] as const)
      await expect(
        copyImage(
          identity.digest,
          tag,
          { ...env, ...fields },
          async () => {},
          run,
        ),
      ).rejects.toThrow(message);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("Docker Hub workflow integration", () => {
  const release = workflow("release.yml");
  const dockerhub = workflow("dockerhub.yml");
  const { preview, publish: writer } = dockerhub.jobs;
  it("passes verified image outputs to the independent Docker Hub workflow", () => {
    expect(release.jobs.dockerhub).toMatchObject({
      needs: "image",
      permissions: { contents: "read" },
      uses: "./.github/workflows/dockerhub.yml",
      with: {
        tag: expression("github.ref_name"),
        revision: expression("needs.image.outputs.revision"),
        digest: expression(
          "needs.image.outputs.digest || needs.image.outputs.main-digest",
        ),
        "tag-object": expression("needs.image.outputs.tag-object"),
      },
    });
    for (const gate of [
      "github.repository == 'enthouan/trello-mcp'",
      "github.event_name == 'push'",
      "needs.image.outputs.stable == 'true'",
    ])
      expect(release.jobs.dockerhub.if).toContain(gate);
    expect(release.jobs.dockerhub.secrets).toEqual({
      DOCKERHUB_USERNAME: expression("secrets.DOCKERHUB_USERNAME"),
      DOCKERHUB_TOKEN: expression("secrets.DOCKERHUB_TOKEN"),
    });
    expect(dockerhub.on.workflow_call.secrets).toEqual({
      DOCKERHUB_USERNAME: { required: true },
      DOCKERHUB_TOKEN: { required: true },
    });
    expect(release.jobs.image.outputs.revision).toBe(
      expression(
        "steps.verify.outputs.revision || needs.release-policy.outputs.revision",
      ),
    );
    expect(release.jobs.image.outputs["tag-object"]).toBe(
      expression("steps.verify.outputs.tag-object"),
    );
    expect(release.jobs.registry.needs).toBe("image");
    expect(release.concurrency).toBeUndefined();
    expect(release.jobs.image.concurrency.group).not.toBe(
      writer.concurrency.group,
    );
  });
  it("pins Hub publisher code to its caller and reads the target from the original Release dispatch", () => {
    const { latest } = dockerhub.jobs;
    expect(latest.if).toContain(
      "github.ref == 'refs/heads/main' && github.ref_protected &&",
    );
    expect(latest.steps[0].with.ref).toBe(expression("github.sha"));
    expect(latest.env.RELEASE_DISPATCH_INPUTS).toBe(
      expression("toJSON(github.event.inputs)"),
    );
    expect(dockerhub.on.workflow_dispatch.inputs.target_sha).toBeUndefined();
    expect(
      dockerhub.on.workflow_dispatch.inputs["main-latest"],
    ).toBeUndefined();
  });
  it("keeps the stable preview secret-free and serializes exact-tag publication", () => {
    expect(Object.keys(dockerhub.on).sort()).toEqual([
      "workflow_call",
      "workflow_dispatch",
    ]);
    expect(dockerhub.on.workflow_dispatch.inputs.publish).toMatchObject({
      type: "boolean",
      default: false,
    });
    expect(preview.if).toContain(
      "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'",
    );
    expect(preview.environment).toBeUndefined();
    expect(JSON.stringify(preview)).not.toContain("secrets.");
    expect(preview.steps).toContainEqual(
      expect.objectContaining({
        id: "preview",
        run: "node --import tsx scripts/dockerhub.ts preview",
      }),
    );
    expect(dockerhub.permissions).toEqual({ contents: "read" });
    expect(writer.permissions).toBeUndefined();
    expect(writer.environment).toBe("dockerhub");
    expect(writer.needs).toBe("preview");
    expect(writer.if).toBe("github.event_name == 'push' || inputs.publish");
    expect(writer.concurrency).toEqual({
      group: `dockerhub-publish-${expression("github.repository")}`,
      queue: "max",
      "cancel-in-progress": false,
    });
    expect(writer.env.EXPECTED_TAG_OBJECT).toBe(
      expression("needs.preview.outputs.tag-object"),
    );
    expect(writer.steps[0]).toMatchObject({
      if: "github.event_name == 'workflow_dispatch'",
      env: {
        ALLOW_RECOVERY: expression("vars.DOCKERHUB_ALLOW_MANUAL_RECOVERY"),
      },
      run: 'test "$ALLOW_RECOVERY" = true',
    });
    for (const job of [preview, writer]) {
      const checkout = job.steps.find((step: { uses?: string }) =>
        step.uses?.startsWith("actions/checkout@"),
      );
      expect(checkout.with).toMatchObject({
        ref: expression("github.sha"),
        "fetch-depth": 0,
        "persist-credentials": false,
      });
      expect(
        job.steps.some(
          (s: { run?: string }) => s.run === "pnpm install --frozen-lockfile",
        ),
      ).toBe(true);
    }
  });
  it("isolates exact-tag writes from anonymous discovery, and verifies the pinned copier", () => {
    type Step = {
      env?: Record<string, string>;
      id?: string;
      run?: string;
      if?: string;
    };
    const steps: Step[] = writer.steps;
    const commands = steps.filter((step) =>
      step.run?.includes("scripts/dockerhub.ts"),
    );
    expect(commands.map((step) => step.run?.split(" ").at(-1))).toEqual([
      "exact",
      "discover",
    ]);
    expect(
      steps.filter((step) =>
        JSON.stringify(step.env ?? {}).includes("secrets."),
      ),
    ).toEqual([commands[0]]);
    expect(commands[0]?.env).toMatchObject({
      DOCKERHUB_TEMP: expression("steps.regctl.outputs.directory"),
      DOCKERHUB_TOKEN: expression("secrets.DOCKERHUB_TOKEN"),
    });
    const pin = steps.find((step) => step.id === "regctl");
    expect(pin?.env).toEqual({
      REGCTL_VERSION: "v0.11.7",
      REGCTL_SHA256:
        "3737fbbdd791e04e7a831640b681f3397a376498e80e2ad9b1b2d27296f239bc",
    });
    for (const check of [
      "Linux/x86_64",
      "regctl-linux-amd64",
      "sha256sum --check --strict",
    ])
      expect(pin?.run).toContain(check);
    expect(
      steps.find((step) => step.run?.includes('rm -rf -- "$DOCKERHUB_TEMP"'))
        ?.if,
    ).toContain("always()");
    expect(JSON.stringify(dockerhub)).not.toContain("continue-on-error");
  });
});
