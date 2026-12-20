# Fork release process

[Publish Docker image](../.github/workflows/docker-publish.yml) runs on pushes
to `main` and manual runs on `main` in `power12317/CPA-Manager-Plus`.
It publishes Linux amd64 and arm64 images to
`ghcr.io/power12317/cpa-manager-plus` with `latest` and `sha-<full commit SHA>`.
The workflow summary records the published digest. PR builds use `push: false`.

Keep `RELEASE_TAG` and `RELEASE_VERSION` aligned with the upstream stable
release included in the source tree. `SOURCE_COMMIT` identifies the fork commit.
When tagging a verified main commit, use the matching upstream version and
never move an existing tag. Pushing a tag triggers no publication.

The fork does not create GitHub Releases, update channels, Docker Hub tags,
Pages deployments or Telegram notifications. Local panel and native builds
remain available through `npm run build` and `bin/release/package-native.sh`.

## Imported release records

[PR Check](../.github/workflows/pr-check.yml) validates new upstream release
notes and the corresponding `docs/release-posts/<tag>-telegram.html` file.
The upstream repository, guide and distribution identifiers in these records
are inputs for local format checks. They do not select the fork's image.
To validate an imported version locally, run
`npm run release:validate -- --tag <tag> --content-only`.

## Release Note Files

```text
docs/release-notes/<tag>-<lang>.md
```

- `<tag>` keeps the `v` prefix, for example `v1.0.2` or `v1.1.0-beta.1`.
- `<lang>` is `zh` for the authored Chinese source or `en` for the English
  mirror translation. The release validator requires both exact filenames;
  historical `zh-CN` files are not used as a publishing fallback.

Examples:

```text
docs/release-notes/v1.0.2-zh.md
docs/release-notes/v1.0.2-en.md
```

### Release Metadata Block (`cpamp-update`)

Every new release's Chinese notes file (`docs/release-notes/<tag>-zh.md`) must contain **exactly one** `cpamp-update` HTML comment block containing JSON metadata.

Minimal template:

```html
<!-- cpamp-update
{
  "summary": {
    "zh": "更新说明",
    "en": "Release update"
  },
  "update": {
    "breaking": false,
    "migration_required": false,
    "minimum_direct_upgrade_version": null,
    "upgrade_guide_url": "https://github.com/seakee/CPA-Manager-Plus/releases/tag/v1.2.3"
  },
  "compatibility": {
    "minimum_cpa_version": null
  }
}
-->
```

Field requirements:
- `summary.zh`: Concise summary in Chinese (required non-empty string, max 4096 bytes).
- `summary.en`: Concise summary in English (required non-empty string, max 4096 bytes).
- `update.breaking`: Must be an explicit boolean (`true` or `false`).
- `update.migration_required`: Must be an explicit boolean (`true` or `false`).
- `update.minimum_direct_upgrade_version`: Valid SemVer tag string, or `null` if there is no lower bound for direct upgrades.
- `update.upgrade_guide_url`: Valid HTTPS URL pointing to the upgrade guide within `https://github.com/seakee/CPA-Manager-Plus/`.
- `compatibility.minimum_cpa_version`: Valid SemVer tag string, or `null` if there is no minimum CPA version requirement.

## Writing Template

Chinese is the authored source. Other languages should preserve the same
structure, links, and statistics. Language switch links must be tag-pinned
GitHub blob URLs under `docs/release-notes/` because GitHub Releases render the
curated note body outside that directory.

```markdown
# CPA Manager Plus <version>

> <n> commits · <files> files changed · +<added> / -<deleted>

> [English ->](https://github.com/seakee/CPA-Manager-Plus/blob/<version>/docs/release-notes/<version>-en.md)

## Overview

<One short paragraph describing the release theme and context.>

## Highlights

### Features

- <User-facing capability description> (`<scope>`)

### Fixes

- <What was fixed and the affected scope>

<Keep only non-empty groups as needed: Performance / Refactor / Docs / Chore / CI / Build. Drop merge commits and noise.>

## Upgrade Notes

<Breaking changes, migration steps, or risk notes. Use "None" if not applicable.>

## Acknowledgements

<List external contributors only. Omit the section when there are none.>

- @<contributor> - <one sentence summarizing the contribution>

---

**Full Changelog**: https://github.com/seakee/CPA-Manager-Plus/compare/<previous tag>...<version>
```

## Commit Type Groups

| Type     | Group       |
| -------- | ----------- |
| feat     | Features    |
| fix      | Fixes       |
| perf     | Performance |
| refactor | Refactor    |
| docs     | Docs        |
| chore    | Chore       |
| ci       | CI          |
| build    | Build       |
