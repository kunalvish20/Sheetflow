export function phoneHref(raw) {
  const phone = String(raw || '').trim().replace(/[^\d+]/g, '');
  return /^\+?\d{7,15}$/.test(phone) ? `tel:${phone}` : null;
}

export function smsHref(raw, message = '') {
  const phone = phoneHref(raw);
  return phone ? `${phone.replace(/^tel:/, 'sms:')}${message ? `?body=${encodeURIComponent(message)}` : ''}` : null;
}

export function whatsappHref(raw, message = '', countryCode = '91') {
  const phone = String(raw || '').trim();
  const digits = phone.replace(/\D/g, '');
  const local = digits.length === 10 || (digits.length === 11 && digits.startsWith('0'));
  const number = local ? countryCode.replace(/\D/g, '') + digits.slice(-10) : digits;
  if (!/^\d{11,15}$/.test(number)) return null;
  return `https://wa.me/${number}${message ? `?text=${encodeURIComponent(message)}` : ''}`;
}
