import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function fixture() {
  const rows = [], optOuts = [['email']], mail = [];
  const sheet = {
    getDataRange: () => ({getValues: () => rows}),
    appendRow: row => rows.push(row),
    getRange: (r,c) => ({setValue: v => rows[r-1][c-1] = v})
  };
  const ss = {getSheetByName: name => name === 'EnrollmentInterest' ? sheet :
    {getDataRange: () => ({getValues: () => optOuts})}};
  const app = vm.createContext({
    Logger: {log() {}},
    SpreadsheetApp: {openById: () => ss, flush() {}},
    ContentService: {MimeType:{JSON:'json'},createTextOutput: body => ({setMimeType: () => JSON.parse(body)})}
  });
  vm.runInContext(readFileSync(new URL('../scripts/Code.gs',import.meta.url),'utf8'),app);
  app.sendEnrollConfirmation = email => {mail.push(email);return true};
  app.isTestEnrollment_ = id => id === 'fixture';
  rows.push([...app.ENROLL_HEADERS,'follow_up_status']);
  const submit = (id, extra={}) => app.handleEnrollIntake({
    intake_id:id,email:id+'@example.invalid',consent_contact:'yes',service_preference:'paid_999',...extra
  });
  return {app,ss,rows,mail,submit,optOuts};
}

test('new guided requests, opt-outs, tests and manual receipts', () => {
  const {app,ss,rows,mail,submit,optOuts} = fixture();
  optOuts.push([' STOP@example.invalid ']);
  submit('a',{checkout_result:'completed'});
  submit('a',{checkout_result:'started'});
  submit('b',{service_preference:'paid_1999'});
  submit('free',{service_preference:'free_self'});
  submit('fixture');
  submit('stop');
  submit('none',{consent_contact:'no'});
  assert.equal(rows.length,7);
  assert.equal(mail.length,3);
  assert.equal(app.guidedFollowUp_(ss).pending,2);
  assert.equal(app.guidedFollowUp_(ss).verified,0);
  rows[1][20]='contacted';
  rows[2][20]='verified';
  assert.equal(app.guidedFollowUp_(ss).pending,0);
  assert.equal(app.guidedFollowUp_(ss).verified,1);
  assert.doesNotMatch(app.guidedReportLine_(),/@|example.invalid/);
});
test('failed persistence never triggers confirmation', () => {
  const {app,submit,mail} = fixture();
  app.SpreadsheetApp.flush = () => {throw Error('failed')};
  assert.equal(submit('failure').status,'error');
  assert.equal(mail.length,0);
});
test('existing sheets and unavailable data are explicit', () => {
  const {app,submit,rows} = fixture();
  rows[0].pop();
  submit('a');
  assert.match(app.guidedReportLine_(),/1 awaiting review.*Add follow_up_status/);
  app.SpreadsheetApp.openById = () => {throw Error('offline')};
  assert.match(app.guidedReportLine_(),/unavailable/);
});
