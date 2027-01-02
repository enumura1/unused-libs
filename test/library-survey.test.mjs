import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect, test} from 'vitest';

test('library survey accounts for every entry, including duplicates and exclusions', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'survey-audit-'));
  try {
    const entry = (name) => ({name, npm:name, file:'entry.js'});
    const sample = ['fine','fine','missing-file','esm','wrong-package','broken-cache'].map(entry);
    const sampleFile = path.join(root,'sample.json');
    const resultFile = path.join(root,'result.json');
    const sampleText = JSON.stringify(sample);
    writeFileSync(sampleFile,sampleText);
    // Pre-seed all cache directories: no npm downloads or library execution.
    for (const [i,x] of sample.entries()) {
      const pkg = path.join(root,'cache',String(i),'x','package');
      mkdirSync(pkg,{recursive:true});
      if(i===5) continue;
      writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:i===4?'wrong':x.npm,version:'1.0.0'}));
      if(i===2) continue;
      writeFileSync(path.join(pkg,'entry.js'),i===3?'export const out = 1;':'window.SurveyApi = function () {}; throw new Error("must never execute")');
    }
    execFileSync(process.execPath,[fileURLToPath(new URL('../survey/libraries.mjs',import.meta.url)),path.join(root,'cache'),resultFile,sampleFile]);
    const results=JSON.parse(readFileSync(resultFile,'utf8'));
    const audit=JSON.parse(readFileSync(resultFile+'.audit.json','utf8'));
    expect(results.map(x=>x.index)).toEqual([0,1]);
    expect(results[0].artifact.sha256).toBe(results[1].artifact.sha256);
    expect(audit).toMatchObject({
      sampleSha256:createHash('sha256').update(sampleText).digest('hex'),
      requested:6,analyzed:2,duplicates:[{index:1,firstIndex:0,entry:sample[1]}],
    });
    expect(audit.excluded.map(({index,reason})=>[index,reason])).toEqual([
      [2,'file not in the npm package'],[3,'ES module, not for a plain script tag'],
      [4,'cached package name or version mismatch'],[5,'missing package metadata'],
    ]);
    expect(audit.excluded[1].artifact.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(audit.analyzed+audit.excluded.length).toBe(audit.requested);
  } finally {rmSync(root,{recursive:true,force:true});}
});
