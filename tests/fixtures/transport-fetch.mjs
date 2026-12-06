import { appendFileSync } from "node:fs";

// Preload only in the server child process. No request can reach the network.
globalThis.fetch = async (input, init) => {
  appendFileSync(process.env.FIXTURE_FETCH_COUNT, "1");
  const url = new URL(input);
  if (url.origin !== "https://api.trello.com" || init.method !== "GET") {
    throw new Error("Unexpected fixture request");
  }
  const card = { id: "64b000000000000000000001", name: "Fixture card" };
  switch (url.pathname) {
    case "/1/members/me":
      return Response.json({ id: "member1", username: "fixture-member" });
    case "/1/boards/board1/lists":
      return Response.json([{ id: "list1", name: "Fixture list" }]);
    case "/1/lists/list1/cards":
      return Response.json([card]);
    case `/1/cards/${card.id}`:
      return Response.json(card);
    case "/1/cards/private-card":
      return new Response("permission denied", { status: 403 });
    default:
      throw new Error("Unexpected fixture request");
  }
};
