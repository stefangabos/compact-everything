import assert from 'node:assert/strict';
import test from 'node:test';
import { format_bytes, format_count, format_duration } from '../extension/popup/format.js';

test('sizes have the decimals that make three digits, and bytes none', () => {
    assert.equal(format_bytes(0), '0 bytes');
    assert.equal(format_bytes(1023), '1023 bytes');
    assert.equal(format_bytes(1024), '1.00 KB');
    assert.equal(format_bytes(9.5 * 1024), '9.50 KB');
    assert.equal(format_bytes(10 * 1024), '10.0 KB');
    assert.equal(format_bytes(12.34 * 1024), '12.3 KB');
    assert.equal(format_bytes(100 * 1024), '100 KB');
    assert.equal(format_bytes(9.994 * 1024), '9.99 KB');
    assert.equal(format_bytes(9.996 * 1024), '10.0 KB');
    assert.equal(format_bytes(99.94 * 1024), '99.9 KB');
    assert.equal(format_bytes(99.96 * 1024), '100 KB');
    assert.equal(format_bytes(1023.4 * 1024), '1023 KB');
    assert.equal(format_bytes(1023.6 * 1024), '1.00 MB');
    assert.equal(format_bytes(1024 ** 4 - 1), '1.00 TB');
    assert.equal(format_bytes(123.4 * 1024 ** 2), '123 MB');
    assert.equal(format_bytes(5 * 1024 ** 5), '5120 TB');
    assert.equal(format_bytes(-2048), '-2.00 KB');
    assert.equal(format_bytes(undefined), '0 bytes');
});

test('counts have a singular', () => {
    assert.equal(format_count(1, 'folder'), '1 folder');
    assert.equal(format_count(0, 'folder'), '0 folders');
    assert.equal(format_count(2, 'folder'), '2 folders');
});

test('durations have two units at most, and are never nothing', () => {
    assert.equal(format_duration(0), '1s');
    assert.equal(format_duration(59400), '59s');
    assert.equal(format_duration(59600), '1m 0s');
    assert.equal(format_duration(3599000), '59m 59s');
    assert.equal(format_duration(3600000), '1h 0m');
    assert.equal(format_duration(3661000), '1h 1m');
});
