import assert from 'node:assert/strict';
import{nonceValidationTime}from'../web/src/sdk-clock.ts';
assert.equal(nonceValidationTime(10000,10001),10001);
assert.equal(nonceValidationTime(10001,10000),10001);
assert.equal(nonceValidationTime(11000,10000),11000);
assert.throws(()=>nonceValidationTime(11001,10000));
assert.throws(()=>nonceValidationTime(-1,10000));
assert.throws(()=>nonceValidationTime(10000,NaN));
console.log(JSON.stringify({suite:'sdk-bounded-nonce-time',checks:6,passed:true}));
