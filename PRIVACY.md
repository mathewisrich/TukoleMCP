# Privacy

Tukole is software you run on your own computer. Its authors run no Tukole server and collect nothing about you or how you use it.

## What Tukole keeps

Everything Tukole keeps is in one folder on your computer: `~/Documents/Tukole`, or the folder `TUKOLE_HOME` names. It holds your facts file, saved jobs, your applications, form answers you gave before, the resumes it made and pictures of filled forms. Nothing in it is uploaded anywhere. To remove it all, delete the folder. The [README](README.md#your-tukole-folder) lists every file in it.

## Data retention

Your facts, saved jobs, applications, saved form answers, tailored resumes and form screenshots stay on your computer only as long as you keep them: Tukole never expires them or uploads them anywhere. Temporary job board responses in `cache/` are kept briefly and can be deleted at any time. To remove all saved data, quit your AI client and delete `~/Documents/Tukole` (or `TUKOLE_HOME`), and remove Playwright's `chromium-*` browser cache folder if nothing else uses it.

## What reaches your AI model

Tukole answers your AI client, and your client passes those answers to its model under that provider's terms. Tukole decides what goes into each answer:

- It sends job postings, your facts except the private ones, form questions, and non-private answers read from the form. Pictures of filled forms stay on your computer. Chat gets the file path.
- It never sends lines you marked private, anything under a heading with "private" in it, or your answers about work authorization, sponsorship, citizenship, gender, pronouns, race and ethnicity, veteran status and disability. Tukole's code holds these back, and tests check that they never appear in a tool result.
- It never sends your Exa or Tavily key.
- It shows the model the lines of a file you name only when the file reads as a resume. Any other file is saved as a proposal for you to open yourself.

## What Tukole sends over the network

Tukole reads public job boards and listing feeds, the pages and forms you ask it to open, and Exa or Tavily search when you give it a key. The AI model writes the addresses Tukole opens, so Tukole checks each one first: it refuses an address that holds your contact details, your facts, your saved answers or a line from a file it read for you, and a link off the job boards it knows with a long query. It downloads its browser once, from Playwright's servers, when you ask. It sends no telemetry, no crash reports and no update checks. The [README](README.md#privacy-policy) lists every destination and when each is used.

The **Your private answers** tab runs locally. **Save and fill** saves your selections in `facts.md` for future applications and picks them on the open form. The job site can read or save filled answers before submission. When you tell Tukole to submit an application, the answers in that form go to the employer's application site, as they would if you filled it in by hand.

## Questions

Open an issue at [github.com/mathewisrich/TukoleMCP/issues](https://github.com/mathewisrich/TukoleMCP/issues). For anything that could expose someone's data, use the private report described in [SECURITY.md](SECURITY.md).
