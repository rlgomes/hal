---
triggers: ["wip", "save", "backup"]
---
If the user asks to save work, backup, or create a work-in-progress commit,
suggest the following:

git add . && git commit -m "wip"
