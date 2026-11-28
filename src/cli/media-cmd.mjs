// src/cli/media-cmd.mjs — `/media`: what images and videos can be generated
// with your keys (extensions/media-generate.js), and the recent video tasks.
//
//   /media                 the models, their prices, and the best pick for each kind of job
//   /media tasks           recent video tasks
//   /media check <task>    check a video task and download it when ready (never resubmits)

import { infoLine, errorLine } from "../ui.mjs";
import mediaExt from "../../extensions/media-generate.js";

export const MEDIA_USAGE = "/media [tasks | check <task id>]";

export async function runMediaCommand(ctx, arg) {
  const [sub = "", id] = String(arg || "").trim().split(/\s+/);
  const t = mediaExt.impl;
  try {
    let out;
    if (!sub) out = await t.media_models({});
    else if (sub === "tasks") out = await t.video_status({});
    else if (sub === "check" && id) out = await t.video_status({ task_id: id });
    else return errorLine(`usage: ${MEDIA_USAGE}`);
    for (const line of String(out).split("\n")) infoLine(line);
  } catch (e) {
    errorLine(`media: ${e.message}`);
  }
}
