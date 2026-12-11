import type { MasterResume } from "./master.ts";

/**
 * The resume as HTML, in a classic layout: one column, a centred name,
 * ruled section headings, dates on the right. One column and plain
 * text on purpose: it is what resume-reading software handles best.
 */

const esc = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const CSS = `
@page { size: Letter; margin: 0.42in 0.5in; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: "Latin Modern Roman", "CMU Serif", "Computer Modern", "Times New Roman", Times, serif;
  font-size: 10pt; line-height: 1.2; color: #000;
  -webkit-hyphens: manual; hyphens: manual;
}
h1 { margin: 0; text-align: center; font-size: 25pt; font-weight: 700; letter-spacing: 0.01em; }
.contacts { margin: 1pt 0 7pt; text-align: center; font-size: 9.2pt; }
h2 {
  margin: 7pt 0 3pt; padding-bottom: 1pt; border-bottom: 0.6pt solid #000;
  font-size: 11.5pt; font-weight: 400; font-variant: small-caps; letter-spacing: 0.03em;
}
.entry { margin: 0 0 3pt; padding-left: 10pt; break-inside: avoid; }
.line { display: flex; justify-content: space-between; gap: 14pt; }
.line .left { font-weight: 700; }
.line.sub { font-size: 9.2pt; font-style: italic; }
.project .left em { font-weight: 400; }
ul { margin: 1pt 0 0; padding-left: 16pt; }
li { margin: 0 0 0.6pt; font-size: 9.2pt; }
.skills, .additional { padding-left: 10pt; font-size: 9.2pt; }
.skills div, .additional div { margin: 0; }
.nb { white-space: nowrap; }
`;

/**
 * Escapes a bullet and keeps each hyphenated word on one line. A word split at
 * its hyphen can be read back joined ("on-" + "device" as "ondevice").
 */
const line = (text: string): string =>
  esc(text).replace(/[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+/g, (word) => `<span class="nb">${word}</span>`);

const bullets = (items: { text: string }[]): string =>
  items.length === 0 ? "" : `<ul>${items.map((b) => `<li>${line(b.text)}</li>`).join("")}</ul>`;

export function renderResume(resume: MasterResume): string {
  const education = resume.education
    .map(
      (e) => `<div class="entry">
  <div class="line"><span class="left">${esc(e.school)}</span><span>${esc(e.location)}</span></div>
  <div class="line sub"><span>${esc(e.degree)}</span><span>${esc(e.dates)}</span></div>
</div>`,
    )
    .join("\n");

  const experience = resume.experience
    .map(
      (e) => `<div class="entry">
  <div class="line"><span class="left">${esc(e.title)}</span><span>${esc(e.dates)}</span></div>
  <div class="line sub"><span>${esc(e.org)}</span><span>${esc(e.location)}</span></div>
  ${bullets(e.bullets)}
</div>`,
    )
    .join("\n");

  const projects = resume.projects
    .map(
      (p) => `<div class="entry project">
  <div class="line"><span class="left">${esc(p.name)} <em>| ${esc(p.stack)}</em></span></div>
  ${bullets(p.bullets)}
</div>`,
    )
    .join("\n");

  const skills = resume.skills.map((s) => `<div><strong>${esc(s.label)}</strong>: ${esc(s.items.join(", "))}</div>`).join("\n");
  const additional = resume.additional.map((a) => `<div><strong>${esc(a.label)}</strong>: ${esc(a.text)}</div>`).join("\n");

  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${esc(resume.basics.name)} - Resume</title><style>${CSS}</style></head>
<body>
<h1>${esc(resume.basics.name)}</h1>
<div class="contacts">${[...(resume.basics.location ? [resume.basics.location] : []), ...resume.basics.contacts].map(esc).join(" | ")}</div>
${resume.educationFirst ? `<h2>Education</h2>\n${education}` : ""}
<h2>Experience</h2>
${experience}
${resume.projects.length > 0 ? `<h2>Products &amp; Projects</h2>\n${projects}` : ""}
<h2>Technical Skills</h2>
<div class="skills">${skills}</div>
${resume.educationFirst ? "" : `<h2>Education</h2>\n${education}`}
${resume.additional.length > 0 ? `<h2>Additional</h2>\n<div class="additional">${additional}</div>` : ""}
</body>
</html>`;
}
