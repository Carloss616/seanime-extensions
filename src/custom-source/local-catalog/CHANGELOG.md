# Changelog

All notable changes to this extension are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.1.0] - 2026-12-15

### Added
- A gist catalog URL that returns 404 is retried once under the file's other name (`local-catalog.json` or `seanime-local-catalog.json`), so the source keeps working after the gist's file is renamed.
