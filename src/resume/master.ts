/**
 * The master resume: the user's own resume as data, read from their facts file (store/facts.ts). Every tailored
 * resume is made from it, and every line on a tailored resume traces back to one of its bullets by id.
 */
export interface MasterResume {
  /** The home city is kept apart from the other contacts so it can be shown on one resume and left off another. */
  basics: { name: string; contacts: string[]; location?: string };
  education: { school: string; location: string; degree: string; dates: string }[];
  experience: { id: string; title: string; dates: string; org: string; location: string; bullets: Bullet[] }[];
  projects: { id: string; name: string; stack: string; bullets: Bullet[] }[];
  skills: { label: string; items: string[] }[];
  additional: { label: string; text: string }[];
  /** Work leads the page unless this is true. Education first is the layout of a new graduate. */
  educationFirst?: boolean;
}

export interface Bullet {
  id: string;
  text: string;
}

/** One role or project, flattened for checking. */
export interface Entry {
  id: string;
  kind: "experience" | "project";
  /** Everything the entry says: its heading lines and all its bullets. */
  context: string;
  bullets: Bullet[];
}

export function entriesOf(resume: MasterResume): Entry[] {
  return [
    ...resume.experience.map((e): Entry => ({
      id: e.id,
      kind: "experience",
      context: [e.title, e.org, ...e.bullets.map((b) => b.text)].join("\n"),
      bullets: e.bullets,
    })),
    ...resume.projects.map((p): Entry => ({
      id: p.id,
      kind: "project",
      context: [p.name, p.stack, ...p.bullets.map((b) => b.text)].join("\n"),
      bullets: p.bullets,
    })),
  ];
}
