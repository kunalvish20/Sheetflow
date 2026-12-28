import test from 'node:test';
import assert from 'node:assert/strict';
import {readAuthLink} from '../src/auth-link.js';

test('only invitation and recovery links ask for a new password',()=>{
 assert.equal(readAuthLink('#access_token=x&type=invite').needsPassword,true);
 assert.equal(readAuthLink('#access_token=x&type=recovery').needsPassword,true);
 assert.equal(readAuthLink('#access_token=x&type=signup').needsPassword,false);
 assert.equal(readAuthLink('').needsPassword,false);
 assert.equal(readAuthLink('#error=access_denied&error_description=Email+link+is+invalid').error,'Email link is invalid');
});
