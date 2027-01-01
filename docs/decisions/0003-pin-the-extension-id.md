# 0003: Pin the extension ID with a manifest key

Status: `IMPLEMENTED` since 2026-11-06 (`e93fd55`). Recorded afterwards from the commit message.

**Choice.** The manifest carries a public key, so the extension has the same ID in every folder and browser ([manifest.json:6](https://github.com/rpp5501/tabside/blob/8e4bb53caea9bed9c49f63c715dce415285a1d22/extension/manifest.json#L6)).

**Why.** The ID used to follow the install folder. A build unpacked elsewhere got a new ID, an empty history and a helper that refused it. Removing the old copy then deleted the chats.

**Consequence.** A build without the key is a different extension. The helper must be registered for the pinned ID.
