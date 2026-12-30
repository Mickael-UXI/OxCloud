const HELP =
  'SITE_CONTACT_URL precisa ser um link https (por exemplo, https://wa.me/ seguido do número com DDI e DDD) ou mailto: com um e-mail.';

const MAILTO = /^mailto:[^\s@?]+@[^\s@?]+\.[^\s@?]+(\?\S*)?$/;
// A wa.me link with letters left in it is the documentation example, not a phone number.
const WHATSAPP_PATH = /^\/\d{10,15}$/;

function isContact(address: string): boolean {
  if (MAILTO.test(address)) return true;
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  if (url.protocol !== 'https:') return false;
  return url.hostname !== 'wa.me' || WHATSAPP_PATH.test(url.pathname);
}

/**
 * The address behind the interest button of the public page. It is visible to every
 * visitor, so it comes from the environment of the build and is never committed.
 */
export function contactLink(value: string | undefined): string {
  const address = value?.trim() ?? '';
  if (!isContact(address)) throw new Error(HELP);
  return address;
}
