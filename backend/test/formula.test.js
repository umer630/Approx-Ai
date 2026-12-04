// Formula engine for Approx Doc sheets (web/js/formula.js, shared with the server): results checked against a reference
// table of expected values (standard spreadsheet semantics), plus errors, cycles, recalculation and CSV round trips.
// The table was cross-checked against LibreOffice Calc (same cells, formulas calculated by LibreOffice): 69 of 76 equal;
// the rest are Excel-vs-LibreOffice differences (Excel error codes #REF!/#NUM! vs LibreOffice Err:502, Excel's coercion
// of "5" typed into SUM), percent display formatting, and CONCAT needing the _xlfn prefix in an .xlsx file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSheet, normalizeSheet, sheetToCsv, csvToSheet, colName, colIndex, FUNCTIONS } from '../../web/js/formula.js';

// A small sales table used by most checks.
const BASE = {
  A1: 'Item', B1: 'Qty', C1: 'Price', D1: 'Total',
  A2: 'Tea', B2: '3', C2: '2.5', D2: '=B2*C2',
  A3: 'Coffee', B3: '2', C3: '4', D3: '=B3*C3',
  A4: 'Cake', B4: '1', C4: '6.75', D4: '=B4*C4',
  A5: 'Juice', B5: '', C5: '3', D5: '=B5*C5',
};
const REFERENCE = [
  ['=SUM(D2:D5)', 22.25], ['=AVERAGE(B2:B5)', 2], ['=MIN(C2:C5)', 2.5], ['=MAX(C2:C5)', 6.75],
  ['=COUNT(B2:B5)', 3], ['=COUNTA(A1:A5)', 5], ['=COUNTBLANK(B2:B5)', 1], ['=PRODUCT(B2:B4)', 6],
  ['=1+2*3', 7], ['=(1+2)*3', 9], ['=2^3^2', 64], ['=-2^2', 4], ['=10/4', 2.5], ['=50%', 0.5], ['=200*10%', 20],
  ['=0.1+0.2', 0.3], ['=7-10', -3], ['="a"&"b"&1', 'ab1'], ['=1=1', true], ['=2<>2', false], ['="abc"="ABC"', true], ['=3>=3', true],
  ['=IF(B2>2,"many","few")', 'many'], ['=IF(B5=0,"none",C5/B5)', 'none'], ['=IF(FALSE,1)', false],
  ['=IFERROR(1/0,"div")', 'div'], ['=IFERROR(5,0)', 5], ['=AND(TRUE,B2>1)', true], ['=OR(FALSE,B4>1)', false], ['=NOT(B2=3)', false],
  ['=ROUND(2.345,2)', 2.35], ['=ROUND(-2.5,0)', -3], ['=ROUND(1234.5,-2)', 1200], ['=ROUNDUP(2.341,2)', 2.35], ['=ROUNDDOWN(2.349,2)', 2.34],
  ['=ABS(-4)', 4], ['=SQRT(16)', 4], ['=POWER(2,10)', 1024], ['=MOD(10,3)', 1], ['=MOD(-3,2)', 1], ['=INT(-2.5)', -3],
  ['=CONCAT(A2," x",B2)', 'Tea x3'], ['=CONCATENATE("a","b")', 'ab'], ['=LEN(A3)', 6], ['=UPPER(A2)', 'TEA'], ['=LOWER("ABC")', 'abc'],
  ['=TRIM("  a   b ")', 'a b'], ['=LEFT(A3,3)', 'Cof'], ['=RIGHT(A3,3)', 'fee'], ['=MID(A3,2,3)', 'off'],
  ['=VLOOKUP("Coffee",A2:D5,4,FALSE)', 8], ['=VLOOKUP("cake",A2:C5,3,FALSE)', 6.75], ['=VLOOKUP(2.6,C2:C3,1)', 2.5],
  ['=INDEX(A2:D5,3,1)', 'Cake'], ['=MATCH("Cake",A2:A5,0)', 3], ['=MATCH(5,C2:C4,1)', 2],
  ['=SUMIF(B2:B5,">1",D2:D5)', 15.5], ['=SUMIF(A2:A5,"C*",D2:D5)', 14.75], ['=COUNTIF(C2:C5,">=3")', 3], ['=COUNTIF(A2:A5,"tea")', 1],
  ['=COUNTIF(A2:A5,"<>Tea")', 3], ['=AVERAGEIF(C2:C5,">2.5")', (4 + 6.75 + 3) / 3], ['=SUM(B2:B5)*2+MAX(C2:C5)', 18.75],
  ['=SUM(D2:D3,10,"5")', 30.5], ['=$B$2+B$3', 5],
];

test('reference table: every formula gives the expected value', () => {
  for (const [f, want] of REFERENCE) {
    const { get } = evaluateSheet({ ...BASE, Z1: f });
    const got = get('Z1');
    if (typeof want === 'number') assert.ok(typeof got === 'number' && Math.abs(got - want) < 1e-9, `${f} → ${got} (want ${want})`);
    else assert.equal(got, want, f);
  }
  assert.ok(FUNCTIONS.length >= 35, `${FUNCTIONS.length} functions`);
});

test('errors follow spreadsheet conventions and propagate', () => {
  const cases = [['=1/0', '#DIV/0!'], ['=A2+1', '#VALUE!'], ['=NOSUCH(1)', '#NAME?'], ['=foo', '#NAME?'], ['=VLOOKUP("Tea",A2:B5,5,FALSE)', '#REF!'],
    ['=VLOOKUP("Milk",A2:B5,2,FALSE)', '#N/A'], ['=SQRT(-1)', '#NUM!'], ['=SUM(1,', '#ERROR!'], ['=1/0+5', '#DIV/0!'], ['=AVERAGE(A1:A1)', '#DIV/0!'], ['=ZZZ99999', '#NAME?'], ['=AZ1001', '#REF!']];
  for (const [f, code] of cases) assert.equal(evaluateSheet({ ...BASE, Z1: f }).display('Z1'), code, f);
});

test('circular references give #CIRC! instead of hanging; recalculation follows changed inputs', () => {
  const s = evaluateSheet({ A1: '=B1+1', B1: '=A1+1', C1: '=C1', D1: '=A1*2' });
  assert.equal(s.display('A1'), '#CIRC!'); assert.equal(s.display('C1'), '#CIRC!'); assert.equal(s.display('D1'), '#CIRC!');
  const before = evaluateSheet({ ...BASE, E1: '=SUM(D2:D5)' }).get('E1');
  const after = evaluateSheet({ ...BASE, B2: '10', E1: '=SUM(D2:D5)' }).get('E1');
  assert.equal(before, 22.25); assert.equal(after, 22.25 + 7 * 2.5);
});

test('display formatting: no float noise, booleans as TRUE/FALSE, empty stays empty', () => {
  const s = evaluateSheet({ A1: '=0.1*3', A2: '=1=1', A3: '', A4: '=A3', A5: '12%', A6: '1e3' });
  assert.equal(s.display('A1'), '0.3'); assert.equal(s.display('A2'), 'TRUE'); assert.equal(s.display('A3'), ''); assert.equal(s.display('A4'), '');
  assert.equal(s.get('A5'), 0.12); assert.equal(s.get('A6'), 1000);
});

test('columns, validation, CSV export of computed values and import', () => {
  assert.equal(colName(0), 'A'); assert.equal(colName(25), 'Z'); assert.equal(colName(26), 'AA'); assert.equal(colIndex('AZ'), 51);
  assert.throws(() => normalizeSheet('{"cells":{"A0":"x"}}'), /Invalid cell/);
  assert.throws(() => normalizeSheet('not json'), /JSON/);
  const n = normalizeSheet({ cells: { B30: '1' } }); assert.equal(n.rows, 30);
  const csv = sheetToCsv({ cells: { A1: 'Name', B1: 'Total', A2: 'He said "hi", ok', B2: '=2*21' } });
  assert.equal(csv, 'Name,Total\n"He said ""hi"", ok",42');
  const back = csvToSheet(csv);
  assert.equal(back.cells.A2, 'He said "hi", ok'); assert.equal(back.cells.B2, '42');
  assert.equal(csvToSheet('a\tb\n1\t2').cells.B2, '2', 'tab-separated');
});
