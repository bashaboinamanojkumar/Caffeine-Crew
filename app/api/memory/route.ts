// The agent's memory, for the user to read and correct (app/MemoryPanel.tsx). Behind APP_TOKEN like
// every other route (proxy.ts).
//   GET     /api/memory[?type=episodic|semantic|procedural][&archived=1|0]   items with their current decay
//   POST    /api/memory            { type, content, pinned?, importance?, scope? }
//   PATCH   /api/memory?id=mem_…   { content?, type?, pinned?, importance?, archived? }
//   DELETE  /api/memory?id=mem_…
// Memory never holds a password, one-time code or key: a user write that looks like one is refused, so it
// can't be stored masked and silently useless. Saved logins belong in the vault (gear → Logins).
import { ARCHIVE_BELOW, HALF_LIFE_DAYS, MEMORY_TYPES, addMemory, deleteMemory, holdsSecret, listMemories, updateMemory, view, type MemoryType } from "@/lib/memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const isType = (v: unknown): v is MemoryType => typeof v === "string" && (MEMORY_TYPES as readonly string[]).includes(v);
const bad = (error: string, status = 400) => Response.json({ error }, { status });
const SECRET = "That looks like a password, code or key. Memory never keeps those: save logins under the gear icon → Logins instead.";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const type = q.get("type");
  const archived = q.get("archived");
  if (type && !isType(type)) return bad(`type must be one of ${MEMORY_TYPES.join(", ")}.`);
  return Response.json({
    items: listMemories({ userId: "me", type: type ? (type as MemoryType) : undefined, archived: archived === null ? undefined : archived === "1" || archived === "true" }),
    halfLifeDays: HALF_LIFE_DAYS,
    archiveBelow: ARCHIVE_BELOW,
  });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (!isType(body.type)) return bad(`Pick a type: ${MEMORY_TYPES.join(", ")}.`);
  if (typeof body.content !== "string" || !body.content.trim()) return bad("Write what the agent should remember.");
  if (holdsSecret(body.content)) return bad(SECRET);
  const m = addMemory({
    type: body.type,
    content: body.content,
    source: "user",
    userId: "me",
    scope: typeof body.scope === "string" ? body.scope : undefined,
    importance: typeof body.importance === "number" ? body.importance : undefined,
    pinned: body.pinned === true,
  });
  return m ? Response.json({ item: view(m) }, { status: 201 }) : bad("Nothing left to remember after removing private values.");
}

export async function PATCH(req: Request) {
  const memoryId = new URL(req.url).searchParams.get("id");
  if (!memoryId) return bad("Which memory? Pass ?id=.");
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (body.type !== undefined && !isType(body.type)) return bad(`type must be one of ${MEMORY_TYPES.join(", ")}.`);
  if (body.content !== undefined && (typeof body.content !== "string" || !body.content.trim())) return bad("Memory content can't be empty.");
  if (typeof body.content === "string" && holdsSecret(body.content)) return bad(SECRET);
  const m = updateMemory(memoryId, {
    content: typeof body.content === "string" ? body.content : undefined,
    type: isType(body.type) ? body.type : undefined,
    importance: typeof body.importance === "number" ? body.importance : undefined,
    pinned: typeof body.pinned === "boolean" ? body.pinned : undefined,
    archived: typeof body.archived === "boolean" ? body.archived : undefined,
  });
  return m ? Response.json({ item: view(m) }) : bad("No such memory.", 404);
}

export async function DELETE(req: Request) {
  const memoryId = new URL(req.url).searchParams.get("id");
  if (!memoryId) return bad("Which memory? Pass ?id=.");
  return deleteMemory(memoryId) ? Response.json({ ok: true }) : bad("No such memory.", 404);
}
