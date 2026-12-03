import test from 'node:test';
import assert from 'node:assert/strict';
import {phoneHref,smsHref,whatsappHref} from '../src/contact.js';

test('phone links open the device calling or SMS app',()=>{
 assert.equal(phoneHref('+91 98765 43210'),'tel:+919876543210');
 assert.equal(smsHref('+91 98765 43210'),'sms:+919876543210');
 assert.equal(phoneHref('no number'),null);
});

test('WhatsApp links accept Indian local and international numbers with encoded draft',()=>{
 assert.equal(whatsappHref('98765 43210','Hi & thanks'),'https://wa.me/919876543210?text=Hi%20%26%20thanks');
 assert.equal(whatsappHref('+1 415 555 2671'),'https://wa.me/14155552671');
 assert.equal(whatsappHref('123'),null);
});
