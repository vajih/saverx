import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const sitemap = read('sitemap.xml');
const hub = read('learn/index.html');
const guides = {
  "repatha": "repatha-copay-card",
  "ozempic": "ozempic-savings-guide",
  "wegovy": "wegovy-cost-without-insurance",
  "mounjaro": "mounjaro-coupon",
  "zepbound": "zepbound-savings-card"
};
const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);

test('guide directory and sitemap', () => {
  assert.equal(new Set(urls).size, urls.length);
  assert.ok(hub.includes('data-guide-filter="medication"'));
  const count = (hub.match(/data-guide-category=/g) || []).length;
  assert.ok(hub.includes('role="status">'+count+' guides'));
  assert.ok(urls.includes('https://saverx.ai/learn/copay-card-not-working.html'));
});

for (const [slug,guide] of Object.entries(guides)) {
  test(slug+' program and guide are distinct and connected', () => {
    const base = '/drugs/'+slug+'/';
    const path = '/drugs/'+guide+'.html';
    const program = read(base.slice(1)+'index.html');
    const article = read(path.slice(1));
    assert.ok(hub.includes('href="'+path+'"'));
    assert.ok(program.includes('href="'+path+'"'));
    assert.ok(article.includes('href="'+base+'#payment-options"'));
    assert.ok(program.includes('id="payment-options"'));
    assert.ok(article.includes('href="/learn/copay-card-not-working.html"'));
    const titles = new Set();
    for (const [route,html] of [[base,program],[path,article]]) {
      const url = 'https://saverx.ai'+route;
      assert.ok(urls.includes(url));
      assert.equal((html.match(/rel="canonical"/g)||[]).length,1);
      assert.ok(html.includes('rel="canonical" href="'+url+'"'));
      const title = html.match(/<title>([^<]+)<\/title>/)[1];
      assert.ok(title.toLowerCase().includes(slug));
      titles.add(title);
      for (const [,json] of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) JSON.parse(json);
    }
    assert.equal(titles.size,2);
    // The client may update the social image, but must preserve the page identity.
    const fn = program.match(/function updateHeadTags\(model\)\{[\s\S]*?\n      \}/);
    if (fn) {
      const writes = [];
      const document = { querySelector: sel => ({setAttribute: () => writes.push(sel)}) };
      vm.runInNewContext(fn[0]+';updateHeadTags({brand:"Test"})', {document, location:{href:'https://saverx.ai'+base+'?src=test#payment-options'}});
      assert.equal(document.title,undefined);
      assert.ok(writes.every(sel=>sel==='meta[property="og:image"]'));
    }
  });
}
