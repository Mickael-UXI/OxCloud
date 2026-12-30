import { contactLink } from '../contact';

/** The one thing a visitor can do today: get in touch. */
export function Interest({ className }: { className: string }) {
  return (
    <a
      href={contactLink(process.env.SITE_CONTACT_URL)}
      className={className}
      target="_blank"
      rel="noopener noreferrer"
    >
      Tenho interesse
    </a>
  );
}
