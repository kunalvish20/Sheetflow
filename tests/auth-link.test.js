import test from 'node:test';
import assert from 'node:assert/strict';
import {readAuthLink,readJoin} from '../src/auth-link.js';

test('only invitation and recovery links ask for a new password',()=>{
 assert.equal(readAuthLink('#access_token=x&type=invite').needsPassword,true);
 assert.equal(readAuthLink('#access_token=x&type=recovery').needsPassword,true);
 assert.equal(readAuthLink('#access_token=x&type=signup').needsPassword,false);
 assert.equal(readAuthLink('').needsPassword,false);
 assert.equal(readAuthLink('#error=access_denied&error_description=Email+link+is+invalid').error,'Email link is invalid');
});
test('a link from the admin is read, anything else is ignored',()=>{
 assert.deepEqual(readJoin('#/join?code=abc&type=invite'),{code:'abc',type:'invite'});assert.equal(readJoin('#/join?code=abc&type=signup'),null);assert.equal(readJoin('#/join'),null);assert.equal(readJoin('#/leads?code=abc&type=invite'),null);
});
