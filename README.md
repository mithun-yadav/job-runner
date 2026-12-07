# Job Apply Agent

A local TypeScript CLI for curating job applications. The first phase supports onboarding and editing the local profile.

## Setup

Use Node.js 20.19+ and pnpm. From this folder:

```sh
pnpm install
pnpm build
pnpm jobagent init
pnpm jobagent profile edit
pnpm test
```

`pnpm jobagent --help` lists implemented commands. Optionally link the built CLI with `pnpm link --global` from this directory to use `jobagent` directly.

Copy `config.example.json` to `config.json` to set initial defaults. The default daily application cap is 15 with a hard maximum of 100. The default minimum fit score is 75. To move your database, set `JOBAGENT_DATA_DIR`. Set `JOBAGENT_CONFIG` to load a different config file. Relative `dataDir` paths in config are resolved next to that file.

Profile data and resume references are saved to SQLite. New local database files are private on Unix. The database is not encrypted, so keep it on a trusted disk. Do not put secrets in config or in the answers bank. Onboarding works offline without an Anthropic API key.

During prompts, press Enter to preserve a value or accept the default, or enter `-` to clear an optional value or list. Enter country and currency codes such as `IN` and `INR`. Salary floor and CTC use annual amounts. Use a JSON object for the reusable answers bank. Resume paths are registered locally; extracting their content is a later phase.
