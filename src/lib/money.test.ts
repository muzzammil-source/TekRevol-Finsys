import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BASE_CURRENCY,
  balanceBasisNote,
  currenciesIn,
  formatMoney,
  formatNative,
  isForeign,
  isMixedCurrency,
} from './money';

test('USD stays compact and AED names itself', () => {
  // The whole bug in one assertion: an AED amount must never render "$".
  assert.equal(formatMoney(1000, 'USD'), '$1,000.00');
  const aed = formatMoney(1000, 'AED');
  assert.ok(!aed.includes('$'), `AED rendered with a dollar sign: ${aed}`);
  assert.ok(aed.includes('AED'), `AED did not name its currency: ${aed}`);
});

test('other currencies carry their own mark, never a dollar sign', () => {
  for (const code of ['AED', 'EUR', 'GBP', 'PKR', 'CAD']) {
    const out = formatMoney(1234.5, code);
    assert.ok(out.includes('1,234.50'), `${code}: ${out}`);
    if (code !== 'USD') assert.notEqual(out, formatMoney(1234.5, 'USD'));
  }
});

test('an unknown code falls back to a suffix instead of a dollar sign', () => {
  const out = formatMoney(1000, 'NOTACURRENCY');
  assert.ok(out.includes('1,000.00'));
  assert.ok(out.includes('NOTACURRENCY'));
  assert.ok(!out.includes('$'));
});

test('a missing currency means the reporting currency, not a guess', () => {
  assert.equal(formatNative(500, null), formatMoney(500, BASE_CURRENCY));
  assert.equal(formatNative(500, undefined), '$500.00');
  assert.equal(formatNative(500, ''), '$500.00');
});

test('codes are matched case- and space-insensitively', () => {
  assert.equal(formatMoney(10, ' aed '), formatMoney(10, 'AED'));
  assert.equal(isForeign(' usd '), false);
  assert.equal(isForeign('aed'), true);
  assert.equal(isForeign(null), false);
});

test('zero, null and negatives format rather than throw', () => {
  assert.equal(formatMoney(0, 'USD'), '$0.00');
  assert.equal(formatMoney(null, 'USD'), '$0.00');
  assert.equal(formatMoney(undefined, 'AED').includes('0.00'), true);
  assert.ok(formatMoney(-250, 'USD').includes('250.00'));
});

test('currenciesIn lists the base first, then the rest alphabetically', () => {
  const rows = [{ currency: 'AED' }, { currency: 'USD' }, { currency: 'EUR' }, { currency: 'AED' }];
  assert.deepEqual(currenciesIn(rows), ['USD', 'AED', 'EUR']);
});

test('a line with no currency counts as the reporting currency', () => {
  assert.deepEqual(currenciesIn([{ currency: null }, {}]), ['USD']);
  assert.equal(isMixedCurrency([{ currency: null }, { currency: 'USD' }]), false);
});

test('mixed currency is detected only when it is real', () => {
  assert.equal(isMixedCurrency([{ currency: 'USD' }, { currency: 'USD' }]), false);
  assert.equal(isMixedCurrency([{ currency: 'USD' }, { currency: 'AED' }]), true);
  assert.equal(isMixedCurrency([]), false);
  assert.equal(isMixedCurrency(null), false);
});

test('a single-currency register gets no caveat, so ordinary views stay clean', () => {
  assert.equal(balanceBasisNote([{ currency: 'USD' }, { currency: 'USD' }]), null);
  assert.equal(balanceBasisNote([]), null);
  assert.equal(balanceBasisNote(null), null);
});

test('a mixed register names every currency and says what the balance is', () => {
  const note = balanceBasisNote([{ currency: 'USD' }, { currency: 'AED' }])!;
  assert.ok(note.includes('AED'));
  assert.ok(note.includes('USD'));
  assert.ok(/Balance is in USD/.test(note));
  // It must say the translation is historical, not today's rate.
  assert.ok(/not re-converted at today's rate/.test(note));
});

test('an all-foreign register still explains the USD balance', () => {
  const note = balanceBasisNote([{ currency: 'AED' }, { currency: 'EUR' }])!;
  assert.ok(note.includes('AED') && note.includes('EUR'));
  assert.ok(/Balance is in USD/.test(note));
});

// --- translatedBasisNote: tables whose figures are ALL already converted ---

import { translatedBasisNote } from './money';

test('an all-USD ledger says nothing', () => {
  assert.equal(translatedBasisNote([{ sourceCurrency: 'USD' }], 'sourceCurrency'), null);
  assert.equal(translatedBasisNote([{}], 'sourceCurrency'), null);
  assert.equal(translatedBasisNote([], 'sourceCurrency'), null);
  assert.equal(translatedBasisNote(null, 'sourceCurrency'), null);
});

test('a ledger with foreign entries explains why the figure is not the invoice', () => {
  const note = translatedBasisNote(
    [{ sourceCurrency: 'USD' }, { sourceCurrency: 'AED' }],
    'sourceCurrency',
  )!;
  assert.ok(/All amounts shown in USD/.test(note));
  assert.ok(note.includes('AED'));
  assert.ok(/not at today's rate/.test(note));
});

test('it names every foreign currency present', () => {
  const note = translatedBasisNote(
    [{ sourceCurrency: 'AED' }, { sourceCurrency: 'EUR' }, { sourceCurrency: 'AED' }],
    'sourceCurrency',
  )!;
  assert.ok(note.includes('AED') && note.includes('EUR'));
});

test('it reads the field it is told to, so the two endpoints can differ', () => {
  // The register returns `currency`; the general ledger `sourceCurrency`.
  assert.equal(translatedBasisNote([{ currency: 'AED' }], 'sourceCurrency'), null);
  assert.ok(translatedBasisNote([{ currency: 'AED' }], 'currency'));
});

test('the two notes describe opposite situations and never both apply', () => {
  // A register: native debit/credit beside a translated balance.
  const register = [{ currency: 'AED' }, { currency: 'USD' }];
  assert.ok(balanceBasisNote(register)!.includes('own currency'));
  // A ledger: everything already translated.
  const ledger = [{ sourceCurrency: 'AED' }, { sourceCurrency: 'USD' }];
  assert.ok(translatedBasisNote(ledger, 'sourceCurrency')!.includes('All amounts shown in USD'));
});
