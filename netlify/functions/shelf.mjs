import { getStore } from "@netlify/blobs";

export default async (req) => {
  const url = new URL(req.url);
  const rawUser = url.searchParams.get("user") || "";
  const user = rawUser.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);

  if (!user) {
    return Response.json({ error: "Missing username" }, { status: 400 });
  }

  const store = getStore("endgroove-shelves");

  if (req.method === "GET") {
    const existing = await store.get(user, { type: "json" });
    return Response.json(existing || null);
  }

  if (req.method === "POST") {
    const body = await req.json();
    const payload = {
      username: user,
      crateIds: Array.isArray(body.crateIds) ? body.crateIds : [],
      discogsCollectionIds: Array.isArray(body.discogsCollectionIds) ? body.discogsCollectionIds : [],
      streamingService: body.streamingService || "apple",
      importedAlbums: body.importedAlbums && typeof body.importedAlbums === "object" ? body.importedAlbums : {},
      updatedAt: Date.now()
    };
    await store.setJSON(user, payload);
    return Response.json({ ok: true, ...payload });
  }

  return new Response("Method Not Allowed", { status: 405 });
};
