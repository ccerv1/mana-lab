import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectNotices, noticesText } from '../src/main/notices.js';

// Labelled unit-test fixture: a fake build layout, not a real build.
describe('licenses and notices', () => {
  it('collects bundled packages, engine libraries and the runtime notices from a build', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'notices-'));
    const out = path.join(dir, 'out');
    for (const part of ['main', 'renderer']) mkdirSync(path.join(out, part), { recursive: true });
    writeFileSync(path.join(out, 'main', 'licenses-main.json'), JSON.stringify([{ name: 'zod', version: '4.0.0', license: 'MIT', text: 'MIT text' }]));
    writeFileSync(
      path.join(out, 'renderer', 'licenses-renderer.json'),
      JSON.stringify([
        { name: 'react', version: '19.0.0', license: 'MIT', text: 'React MIT' },
        { name: 'zod', version: '4.0.0', license: 'MIT', text: 'MIT text' },
      ]),
    );
    const engine = path.join(dir, 'engine');
    mkdirSync(path.join(engine, 'jre', 'legal', 'java.base'), { recursive: true });
    writeFileSync(path.join(engine, 'FORGE-LICENSE.txt'), 'GNU GENERAL PUBLIC LICENSE');
    writeFileSync(path.join(engine, 'java-dependencies.json'), JSON.stringify([{ group: 'com.google.guava', artifact: 'guava', version: '33', licenses: ['Apache License, Version 2.0'], url: null }]));
    writeFileSync(path.join(dir, 'LICENSE'), 'GPL text');
    const n = collectNotices({ outDir: out, licenseFiles: [path.join(dir, 'missing'), path.join(dir, 'LICENSE')], engineDirs: [path.join(dir, 'nope'), engine], forge: { tag: 'forge-2.0.16', commit: 'abc' } });
    expect(n.npm.map((p) => p.name)).toEqual(['react', 'zod']); // de-duplicated across bundles
    expect(n.java?.[0]?.artifact).toBe('guava');
    expect(n.javaRuntime).toMatchObject({ bundled: true, modules: ['java.base'] });
    expect(n.manaLab.text).toBe('GPL text');
    const text = noticesText(n);
    expect(text).toContain('Forge forge-2.0.16 (abc), GPL-3.0, unmodified');
    expect(text).toContain('com.google.guava:guava 33 — Apache License, Version 2.0');
    expect(text).toContain('---- react 19.0.0 (MIT) ----\nReact MIT');
    expect(text).toContain('not affiliated with Wizards of the Coast or Scryfall');
  });
});
