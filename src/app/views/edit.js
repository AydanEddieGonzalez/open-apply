// #edit/profile/<profileId>, #edit/tailored/<url>, #edit/letter/<url>: the editor on its own,
// filling the window (the side panel opens it in a pop-up window). Closing a profile's resume goes
// to the Career hub; closing a job's resume or letter closes the pop-up (or goes home in a tab).

import { h, toast } from "../ui.js";
import { openEditor } from "../editor/editor.js";

export async function render({ go }, [kind = "profile", id = ""]) {
  const jobKind = kind === "tailored" || kind === "letter";
  setTimeout(() => {
    openEditor({ kind, profileId: !jobKind && id ? id : undefined, url: jobKind ? id : undefined, fullWindow: true })
      .catch((e) => toast(e.message, "error"))
      .then(() => {
        if (!jobKind) return go("#profile");
        if (history.length <= 1) window.close();
        go("#home");
      });
  });
  return h("div", { class: "page" });
}
