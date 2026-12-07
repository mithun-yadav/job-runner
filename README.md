# Job Apply Agent

A local TypeScript CLI for curating job applications. It supports local onboarding, Greenhouse and Lever discovery, and a ranked shortlist. It does not fill or submit applications yet.

## Setup

Use Node.js 20.19+ and pnpm. From this folder:

```sh
pnpm install
pnpm build
pnpm jobagent init
pnpm jobagent profile edit
pnpm test
```

`pnpm jobagent --help` lists implemented commands.

Copy `config.example.json` to `config.json` to set initial defaults. The default daily application cap is 15 with a hard maximum of 100. The default minimum fit score is 75. To move your database, set `JOBAGENT_DATA_DIR`. Set `JOBAGENT_CONFIG` to load a different config file. Relative `dataDir` paths in config are resolved next to that file.

Profile data and resume references are saved to SQLite. New local database files are private on Unix. The database is not encrypted, so keep it on a trusted disk. Do not put secrets in config or in the answers bank. Onboarding works offline without an Anthropic API key.

During prompts, press Enter to preserve a value or accept the default, or enter `-` to clear an optional value or list. Enter country and currency codes such as `IN` and `INR`. Salary floor and CTC use annual amounts. Use a JSON object for the reusable answers bank. Resume paths are registered locally; extracting their content is a later phase.

## Discover and rank jobs

Edit `companies.yml` to follow the boards you want. The file accepts three source sections (`greenhouse`, `lever`, and `lever-eu`), each with two-space-indented `board-token: Company display name` entries. Use `companiesFile` in config to choose another file.

```sh
pnpm jobagent discover
pnpm jobagent add-url 'https://job-boards.greenhouse.io/COMPANY/jobs/JOB_ID'
pnpm jobagent score --limit 5
pnpm jobagent queue
```

Set `ANTHROPIC_API_KEY` in your local environment before running `score`. No key is needed for discovery or viewing an existing queue. Scoring sends the target roles, seniority, skills, and public job text to Anthropic. It does not send contact information, answers, or resume files. Scoring records API token usage locally. Set `models.score` to change the model. The default Haiku 4.5 uses temperature zero. Haiku 5.5 and other current models do not accept that parameter. See [Anthropic's API parameter deprecations](https://platform.claude.com/docs/en/about-claude/model-deprecations).

Discovery uses the [Greenhouse Job Board API](https://docs.greenhouse.io/job-board.html) and [Lever Postings API](https://github.com/Lever/postings-api). Discovery and `add-url` never sign in to job boards. On other public company pages, the URL resolver checks `robots.txt` and looks for a single supported ATS link. Only add company pages that permit automated access. If a link is blocked, unavailable, or ambiguous, the CLI saves the URL for manual review.

Hard filters use explicit posting details, so unknown salary, location country, or sponsorship information may still need your review. Use `score --limit N` to bound the number of jobs sent for scoring while budget enforcement is still pending.
