import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const source = read('assets/js/enroll.js');
const html = read('get-help/index.html');

// Exercise the page's actual click and submit handlers without sending network traffic.
function setup(links = {}, search = '?drug=repatha') {
  const nodes = new Map(), events = [], posts = [], opened = [];
  function element(attributes = {}) {
    return {
      value: '', style: {}, classList: { toggle() {} },
      focus() {}, scrollIntoView() {}, checkValidity: () => true,
      getAttribute: key => attributes[key],
      setAttribute(key, value) { attributes[key] = value; },
      removeAttribute(key) { delete attributes[key]; },
      addEventListener(event, handler) { this[event] = handler; }
    };
  }
  const buttons = {};
  for (const [, group, body] of html.matchAll(/<fieldset data-group="([^"]+)">([\s\S]*?)<\/fieldset>/g)) {
    const opts = [...body.matchAll(/data-value="([^"]+)"/g)].map(([, value]) =>
      buttons[value] = element({'data-value':value}));
    nodes.set('[data-group="' + group + '"]', {querySelectorAll: () => opts});
  }
  const steps = [...html.matchAll(/data-step="([^"]+)"/g)].map(([,name]) => element({'data-step':name}));
  function get(key) {
    if (key.startsWith('#')) assert.ok(html.includes('id="' + key.slice(1) + '"'), key);
    if (!nodes.has(key)) nodes.set(key, element());
    return nodes.get(key);
  }
  const script = source.replace(/var STRIPE_LINKS = \{[\s\S]*?\};/, 'var STRIPE_LINKS = '+JSON.stringify(links)+';');
  vm.runInNewContext(script, {
    document: { querySelector:get, querySelectorAll: sel => sel === '[data-step]' ? steps : [] },
    location: { search }, URLSearchParams, Blob,
    window: { gtag: (_,event) => events.push(event), open: (...args) => opened.push(args) },
    fetch: async () => ({json:async () => ({items:[]})}),
    navigator: { sendBeacon(_,body) { posts.push(body); return true; } }
  });
  return {get,buttons,events,posts,opened,step:()=>steps.find(s=>!s.hidden).getAttribute('data-step')};
}

const submit = page => page.get('#contactForm').submit({preventDefault() {}});
for (const [tier,link] of [
  ['free_self',''], ['paid_999',''], ['paid_1999',''],
  ['paid_999','https://example.invalid/checkout'],
  ['paid_999','https://buy.stripe.com/test_mockA'],
  ['paid_1999','https://buy.stripe.com/test_mockB']
]) {
  test(tier + ' with ' + (link || 'no payment link'), async () => {
    const page = setup({[tier]:link});
    const {get,buttons,events,posts,opened,step} = page;
    get('#situationContinue').click();
    assert.equal(step(),'insurance');
    buttons.unsure.click();
    get('#situationContinue').click();
    assert.equal(step(),'preference');
    buttons[tier].click();
    get('#preferenceContinue').click();
    assert.equal(step(),'contact');
    get('#emailInput').value = 'mock@example.invalid';
    submit(page);
    assert.equal(posts.length,0);
    get('#consentCheck').checked = true;
    submit(page);
    submit(page);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(posts.length,1);
    const data = new URLSearchParams(await posts[0].text());
    assert.equal(data.get('service_preference'),tier);
    assert.equal(data.get('prescription_status'),'');
    assert.equal(data.get('primary_difficulty'),'');
    assert.equal(opened.length,0);
    if (tier === 'free_self') return assert.equal(step(),'done');
    assert.equal(step(),'checkout');
    if (link.startsWith('https://buy.stripe.com/')) {
      assert.ok(events.includes('checkout_offered'));
      get('#checkoutBtn').click();
      assert.equal(opened[0][0],link+'?client_reference_id='+data.get('intake_id'));
      assert.ok(opened[0][2].includes('noreferrer'));
      assert.equal(new URLSearchParams(await posts[1].text()).get('checkout_result'),'started');
    } else {
      assert.ok(events.includes('reservation_requested'));
      assert.equal(get('#checkoutPay').hidden,true);
      get('#reserveContinue').click();
      assert.equal(step(),'done');
    }
  });
}
test('a checkout return cannot establish a sale', () => {
  const page = setup({},'?checkout=success');
  assert.match(page.get('#doneMessage').textContent,/does not confirm payment/);
  assert.equal(page.posts.length,0);
});
