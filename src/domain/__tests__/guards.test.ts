import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { getErrCode, isSupportedNodeVersion, NODE_RANGE_LABEL, nonEmptyStr } from '../guards.ts';

void describe('src/domain/guards', () => {
  void it('accepts Node 22.20+ and Node 24+ while rejecting older versions', () => {
    assert.equal(NODE_RANGE_LABEL, '^22.20.0 || >=24.0.0');
    assert.equal(isSupportedNodeVersion('22.20.0'), true);
    assert.equal(isSupportedNodeVersion('24.0.0'), true);
    assert.equal(isSupportedNodeVersion('26.13.0'), true);
    assert.equal(isSupportedNodeVersion('22.19.9'), false);
    assert.equal(isSupportedNodeVersion('23.11.0'), false);
    assert.equal(isSupportedNodeVersion('20.18.0'), false);
  });

  void it('trims non-empty strings and extracts string error codes safely', () => {
    assert.equal(nonEmptyStr('  hello  '), 'hello');
    assert.equal(nonEmptyStr('   '), undefined);
    assert.equal(nonEmptyStr(123), undefined);
    assert.equal(getErrCode({ code: 'ENOENT' }), 'ENOENT');
    assert.equal(getErrCode({ code: 42 }), undefined);
    assert.equal(getErrCode(null), undefined);
  });
});
