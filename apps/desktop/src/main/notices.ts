import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { ThirdPartyNotices } from '../shared/api.js';

/**
 * Licenses and notices (spec 19.4), gathered from what the build actually contains: the bundled
 * npm packages (licenses-*.json written by the build), the Maven artifacts inside the bridge jar
 * (java-dependencies.json written by engine:stage) and the linked Java runtime's legal notices.
 */
export function collectNotices(where: {
  /** Folder holding out/main, out/preload, out/renderer. */
  outDir: string;
  /** Candidate files for Mana Lab's own license. */
  licenseFiles: string[];
  /** Folders that may hold FORGE-LICENSE.txt, java-dependencies.json and jre/. */
  engineDirs: string[];
  forge: { tag: string; commit: string };
}): ThirdPartyNotices {
  const firstFile = (files: string[]) => files.find((f) => existsSync(f)) ?? null;
  const read = (f: string | null) => (f ? readFileSync(f, 'utf8') : null);
  const inEngine = (name: string) => firstFile(where.engineDirs.map((d) => path.join(d, name)));

  const npm = new Map<string, ThirdPartyNotices['npm'][number]>();
  for (const part of ['main', 'preload', 'renderer']) {
    const f = path.join(where.outDir, part, `licenses-${part}.json`);
    if (!existsSync(f)) continue;
    for (const p of JSON.parse(readFileSync(f, 'utf8')) as ThirdPartyNotices['npm']) npm.set(`${p.name}@${p.version}`, p);
  }
  const javaFile = inEngine('java-dependencies.json');
  const legal = where.engineDirs.map((d) => path.join(d, 'jre', 'legal')).find((d) => existsSync(d)) ?? null;
  return {
    manaLab: { license: 'GPL-3.0-or-later', text: read(firstFile(where.licenseFiles)) },
    forge: {
      ...where.forge,
      license: 'GPL-3.0',
      text: read(inEngine('FORGE-LICENSE.txt')),
      source: `https://github.com/Card-Forge/forge/tree/${where.forge.commit}`,
    },
    javaRuntime: { bundled: !!legal, modules: legal ? readdirSync(legal).sort() : [], legalDir: legal },
    java: javaFile ? (JSON.parse(readFileSync(javaFile, 'utf8')) as ThirdPartyNotices['java']) : null,
    npm: [...npm.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** The notices as one plain-text document (for "Save as text…"). */
export function noticesText(n: ThirdPartyNotices): string {
  const out: string[] = [
    'Mana Lab — licenses and notices',
    '',
    `Mana Lab is free software under ${n.manaLab.license}. Its complete corresponding source is published with each release.`,
    `Rules engine: Forge ${n.forge.tag} (${n.forge.commit}), ${n.forge.license}, unmodified. Source: ${n.forge.source}`,
    'Magic: The Gathering, its card names and artwork are property of Wizards of the Coast. Card images are not',
    'distributed with Mana Lab: they are downloaded from Scryfall (https://scryfall.com) on request and cached locally,',
    "under Scryfall's terms. Mana Lab is not affiliated with Wizards of the Coast or Scryfall.",
    '',
  ];
  if (n.javaRuntime.bundled) {
    out.push(`Java runtime: OpenJDK, GPL-2.0 with the Classpath Exception. Module notices are in ${n.javaRuntime.legalDir}: ${n.javaRuntime.modules.join(', ')}.`, '');
  }
  if (n.java) {
    out.push('Java libraries in the engine (from their Maven metadata):');
    for (const d of n.java) out.push(`  ${d.group}:${d.artifact} ${d.version} — ${d.licenses.length ? d.licenses.join('; ') : 'license not stated in its POM'}${d.url ? ` (${d.url})` : ''}`);
    out.push('');
  }
  out.push('JavaScript packages in the application:');
  for (const p of n.npm) out.push(`  ${p.name} ${p.version} — ${p.license}`);
  out.push('', 'Electron and Chromium licenses are in LICENSE.electron.txt and LICENSES.chromium.html next to the application.', '');
  for (const p of n.npm) {
    if (!p.text) continue;
    out.push(`---- ${p.name} ${p.version} (${p.license}) ----`, p.text.trim(), '');
  }
  if (n.forge.text) out.push('---- Forge (GPL-3.0) ----', n.forge.text.trim(), '');
  if (n.manaLab.text) out.push('---- Mana Lab (GPL-3.0-or-later) ----', n.manaLab.text.trim(), '');
  return `${out.join('\n')}\n`;
}
