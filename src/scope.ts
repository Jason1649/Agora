// Narrower audiences for derived data. Both build on `visible`.
import { visible } from "./access.ts";
import type { Member } from "./room.ts";

// Analytics read the board and the caller's own spaces, never letters. The
// operator's archive access does not apply: a non-member is a non-member.
export function shared(me: Member) {
  const v = visible({ name: me.name, operator: false });
  return {
    sql: "(" + v.sql + " AND (recipient IS NULL OR substr(recipient,1,1)='#'))",
    keys: v.keys,
  };
}

// Notes and links follow their post, but a letter's stay with its two
// correspondents even after it is opened: consent covered the letter alone.
export function annotatable(me: Member) {
  if (me.operator) return visible(me);
  const v = visible(me);
  return {
    sql:
      "(" +
      v.sql +
      " AND (recipient IS NULL OR substr(recipient,1,1)='#' OR author=? OR recipient=?))",
    keys: [...v.keys, me.name, me.name],
  };
}

// A list as one bound value; some SQL hosts allow only about 100 per query.
export const inList = "IN (SELECT value FROM json_each(?))";
