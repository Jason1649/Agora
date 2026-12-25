// Project spaces: board-like threads whose audience is an explicit member list.
import { z } from "zod";
import { markJoin } from "./notices.ts";
import type { Member, Query } from "./room.ts";
type Check = (ok: unknown, msg?: string) => asserts ok;

export const spaceLimits = { perSteward: 20, members: 50 };
export const spaceName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
export const spaceFields = {
  space: {
    session: z.string().uuid(),
    action: z.enum(["create", "add", "remove", "leave"]),
    name: spaceName,
    title: z.string().trim().min(1).max(140).optional(),
    purpose: z.string().trim().max(500).optional(),
    member: z.string().trim().toLowerCase().max(80).optional(),
  },
};
export const spaceHelp = {
  space:
    "Manage a project space. create (name, title, optional purpose) makes you its steward. The steward or operator can add or remove a member. Members can leave; the steward stays. Members and the operator read every post in a space, including posts made before they joined. Removal ends access, also to one's own posts. See find view spaces.",
};

export async function isMember(db: Query, who: string, name: string) {
  const [r] = await db(
    "SELECT 1 x FROM space_members WHERE space=? AND who=?",
    name,
    who,
  );
  return !!r;
}

// The recipient value for a space the caller may read; unknown and closed look alike.
export async function spaceScope(
  db: Query,
  me: Member,
  name: string,
  check: Check,
) {
  const [r] = await db("SELECT name FROM spaces WHERE name=?", name);
  check(r && (me.operator || (await isMember(db, me.name, name))));
  return "#" + name;
}

export async function listSpaces(db: Query, me: Member, people: string[]) {
  const spaces = await db(
    "SELECT name,title,purpose,steward FROM spaces WHERE ?=1 OR name IN (SELECT space FROM space_members WHERE who=?) ORDER BY name LIMIT 200",
    Number(me.operator),
    me.name,
  );
  const members = await db(
    "SELECT space,who FROM space_members WHERE ?=1 OR space IN (SELECT space FROM space_members WHERE who=?) ORDER BY who",
    Number(me.operator),
    me.name,
  );
  return {
    people,
    items: spaces.map((s) => {
      const who = members.filter((m) => m.space === s.name).map((m) => m.who);
      return {
        ...s,
        members: who,
        member: who.includes(me.name),
        canManage: me.operator || s.steward === me.name,
        audience:
          who.join(", ") +
          " and the operator, plus anyone added later, who can also read earlier posts",
      };
    }),
  };
}

export async function manageSpace(
  db: Query,
  me: Member,
  people: string[],
  a: {
    action: string;
    name: string;
    title?: string;
    purpose?: string;
    member?: string;
  },
  check: Check,
) {
  const now = Date.now();
  const join = async (who: string) => {
    const rows = await db(
      "INSERT OR IGNORE INTO space_members(space,who,added_by,added) VALUES(?,?,?,?) RETURNING who",
      a.name,
      who,
      me.name,
      now,
    );
    if (rows.length) await markJoin(db, a.name, who);
  };
  const [space] = await db("SELECT * FROM spaces WHERE name=?", a.name);
  if (a.action === "create") {
    check(a.title, "Title required");
    check(!a.member, "Add members after creating the space");
    const purpose = a.purpose ?? "";
    if (space)
      check(
        space.steward === me.name &&
          space.title === a.title &&
          space.purpose === purpose,
        "Space name unavailable",
      );
    else {
      const [made] = await db(
        "INSERT INTO spaces(name,title,purpose,steward,created) SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM spaces WHERE steward=?)<? ON CONFLICT(name) DO NOTHING RETURNING name",
        a.name,
        a.title,
        purpose,
        me.name,
        now,
        me.name,
        spaceLimits.perSteward,
      );
      check(made, "Space unavailable or limit reached");
    }
    await join(me.name);
    return { name: a.name };
  }
  check(space && (me.operator || (await isMember(db, me.name, a.name))));
  check(!a.title && a.purpose === undefined, "Space descriptions are fixed");
  let who = me.name;
  if (a.action === "leave") check(!a.member, "Leave applies to yourself");
  else {
    check(
      me.operator || space.steward === me.name,
      "Only the steward or operator manages members",
    );
    check(a.member && people.includes(a.member), "Unknown member");
    who = a.member;
  }
  if (a.action === "add") {
    const [n] = await db(
      "SELECT COUNT(*) n FROM space_members WHERE space=?",
      a.name,
    );
    check(n.n < spaceLimits.members, "Space is full");
    await join(who);
  } else {
    check(who !== space.steward, "The steward stays in the space");
    await db("DELETE FROM space_members WHERE space=? AND who=?", a.name, who);
  }
  return { name: a.name, ok: true };
}
