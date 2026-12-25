# Move from Mem0 to Mirabase

Import two fictional users' coffee preferences from [memories.json](memories.json), then ask the same question
in each user's Space. The [importer](../../integrations/migrate/) writes memories directly, so you need neither
a Mem0 account nor a chat model.

## Run it

Use Bash, Node.js 22 or later with npx, curl, jq and [Docker with Compose](../../docs/self-hosting.md#starter).
The first run downloads the starter images, the local embedding model and the migration CLI.

From the repository root, start the local engine and load its address and key into your shell:

```sh
docker compose -f compose.quickstart.yml up -d --wait
eval "$(docker compose -f compose.quickstart.yml exec -T engine node dist/starter/main.js env)"
```

Then run:

```sh
bash examples/migrate-from-mem0/run.sh
```

The dry run reads five rows and leaves out Dev's expired coffee tasting. With `--apply --space-per-user`,
the importer writes the four remaining memories to two Spaces. The prefix `example-mem0-` keeps the example
separate from other users named `lina` or `dev`.

The script calls `POST /v2/retrieval/context` with one Space at a time, as the SDK's `recall` does. It checks
that each user gets both of their memories and none of the other user's. The last step repeats the
import and fails if it writes or updates anything.

On a fresh starter, the output after the preview looks like this. Each citation pairs the memory's Entry ID
with its version ID. The IDs and order can vary.

```text
2. Import into one Space per user
Written: 4, already imported: 0
3. Recall coffee preferences
ext:example-mem0-lina
  [ent_125cf6be17e72a27@ver_56fcb8921667eb68] Prefers dark roast coffee
  [ent_49557c9cb3981049@ver_53fd0f026deddb97] Brews coffee in a French press
ext:example-mem0-dev
  [ent_1c2762cf512a9892@ver_954cf5a6e6f98082] Prefers light roast coffee
  [ent_f9bd7933fce683ac@ver_a36d9012588958a0] Brews coffee with a pour-over dripper
4. Repeat with the same progress file
Written: 0, already imported: 4
```

## Run it again

The importer records each successful write in `examples/migrate-from-mem0/memories.json.mirabase-import.state`
(ignored by Git). Keep this file to resume after an interruption. On later runs both imports skip all four memories.

If the script reports a missing variable or authentication fails, repeat the `eval` command in the same shell.
It sets `MIRABASE_API_URL` and `MIRABASE_API_KEY`. Keep the starter key private.

If you switched to a fresh starter, the old progress file can cause a destination mismatch or missing recall
results. To start over on that empty starter, remove only the local progress file and rerun:

```sh
rm examples/migrate-from-mem0/memories.json.mirabase-import.state
bash examples/migrate-from-mem0/run.sh
```

Removing the file does not delete any memories from Mirabase.
