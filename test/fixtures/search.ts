import type { Embed } from "eumenes-curiosity/search";
import { record } from "../support/evidence.js";

export function encoder() {
  const calls: { texts: string[]; role: string }[] = [];
  let space = "synthetic-v1";
  const embed: Embed = async (texts, role) => {
    const call = { texts: [...texts], role };
    calls.push(call);
    record(call);
    return {
      space,
      dimension: 2,
      vectors: texts.map((text) => {
        if (role === "query") return [5, 0];
        if (text.includes("予約")) return [2, 0];
        if (text.includes("講演")) return [3, 4];
        if (text.includes("回線")) return [0, 1];
        return [-1, 0];
      }),
    };
  };
  return {
    embed,
    calls,
    change: () => {
      space = "synthetic-v2";
    },
  };
}
