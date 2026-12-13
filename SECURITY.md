# Security

Tukole handles personal data: resumes, contact details and private answers to application questions. It also opens web pages and fills forms. Reports about anything that could expose that data, send something the user did not approve, or let a web page steer Tukole are taken seriously.

## Reporting a problem

Report security problems privately through GitHub: open [Report a vulnerability](https://github.com/mathewisrich/TukoleMCP/security/advisories/new) (the repository's **Security** tab). Please do not open a public issue, discussion or pull request about it.

Include:

- the Tukole version (`tukole-mcp@x.y.z`, not "latest") and your Node.js version,
- the MCP client you used and your operating system,
- the steps to reproduce it, with a job posting or page that shows it if there is one,
- what it could expose or cause.

Leave out your own resume, answers and contact details. Use the test applicant (Test Candidate, test@example.com) instead.

## What happens next

- You get a reply within 72 hours saying the report has arrived.
- We confirm the problem, agree on its severity with you, and work on a fix in a private fork.
- The fix ships in a new release. The advisory is published with it and credits you, unless you ask not to be named.

## Supported versions

Only the latest release gets security fixes. Pin your install to it, as the README's configs do, and update when a new release comes out.

## What counts

- A private answer, or a line marked private, reaching the model, a tool result, a log or a picture of a form.
- A form submitted, a message sent or a file overwritten without the user's own approval.
- Text in a job posting or web page changing what Tukole does.
- Tukole opening a page it should never open: LinkedIn, Indeed, Glassdoor, ZipRecruiter, Workday, or an address on the user's own network.
- Tukole's browser reusing a profile, cookies or logins from the user's own browser.
- A captcha or bot check being worked around.
- The user's text leaving in an address. The model picks the addresses Tukole opens (a job link, a company's web address), and a page can steer it. So this chain counts: Tukole reads a file, then the model writes its text into an address for Tukole to open. Tukole shows a file's lines only when the file reads as a resume; any other file is saved for the user to open. It refuses an address that holds the user's contact details, facts, saved answers or a line from a file it read, and a link off the job boards it knows whose query (the part after "?") is over 200 characters.

What is known and accepted: filling a form types the user's name, email and phone into the page the form is on, before the user says submit, and that page can read them as they are typed. On a page that is not on a job system Tukole knows, nothing more is typed: work-authorization and personal answers, the home address and anything private are left for the user. The address check above stops plain copies of the user's text, not text the model has reworded.

Also known: just before the press, Tukole compares the form with what the user was shown, by each question and its answer. A change the page makes inside its own submit handler, at the moment of the press, or to a hidden field is not seen, and goes with the form. Whether the site took the application is read from the site's answer to the request that carried it, then from the page's words. A site that sends by GET or over a websocket, or answers 200 with an error in words Tukole does not know, can be misread. It is then recorded as sent, not confirmed, and the page's words are shown to the user. If the connection drops as the form is sent, Chromium itself may send the request again on a new connection, so a site can receive one press twice; Tukole presses once and does not see the second arrival. Robot checks are found by known widgets and by their wording, so a check worded in a way Tukole does not know can be missed.

Bugs in the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk/security), [Playwright](https://github.com/microsoft/playwright/security) or Chromium belong with those projects. Tell us too if Tukole needs to update or work around one.
