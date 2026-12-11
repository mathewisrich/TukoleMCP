# Changelog

Every release is listed here, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html): a fix raises the patch number, a new tool or option raises the minor number, and a tool removed or renamed, a breaking change to a tool's parameters, or a higher minimum Node version raises the major number.

## [0.1.0] - 2026-12-11

The first public release.

### Added

- 19 tools for a job search, run over stdio by any MCP client: setup and facts, jobs, resume, applications, people and tracking.
- Live job search across about 58,000 public boards on 24 applicant tracking systems, the Remotive, Remote OK, Himalayas and Arbeitnow feeds, and Exa or Tavily web search when a key is set. Filters for remote work, location, pay, posting date, visa wording, and phrases a posting must or must not say.
- Answers about a job quoted word for word from its posting.
- Resume tailoring: every reworded line is checked against the user's facts file, printed to a one-page PDF and read back.
- Application forms filled in Tukole's own Chromium with a fresh profile, and sent only on the user's own words.
- People search through public web search, and outreach drafts that the user sends.
- An application tracker with a limit of two applications per company.
- Private answers (work authorization, sponsorship, citizenship, gender, pronouns, race and ethnicity, veteran status, disability) held back from the model and from every tool result.

[0.1.0]: https://github.com/mathewisrich/TukoleMCP/releases/tag/v0.1.0
