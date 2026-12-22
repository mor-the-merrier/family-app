/*
 * What each kind of family member can do.
 *
 * To give toddlers a new button: add an action here (or reuse one) and put its id
 * in the `actions` list of the member type. The screen builds itself from this file.
 *
 * Action modes:
 *   timer        start/stop. With `sides`, one button per side.
 *   moment       logged at one point in time; `ask` is the detail to fill in.
 *   appointment  a future date and time.
 *   list         a checklist card on the member's page: 'bag' (fills up again for every
 *                daycare day) or 'buy' (also collected on the house page).
 */
export const ACTIONS = {
  feeding: { label: 'הנקה', mode: 'timer', sides: { right: 'ימין', left: 'שמאל' } },
  sleep: { label: 'שינה', mode: 'timer', startText: 'נרדם עכשיו' },
  medicine: { label: 'תרופה', mode: 'moment', ask: 'איזו תרופה?', askAmount: 'כמה? (לא חובה)' },
  diaper: { label: 'חיתול', mode: 'moment' },
  wellBaby: { label: 'טיפת חלב', mode: 'appointment', defaultTitle: 'טיפת חלב' },
  appointment: { label: 'תור', mode: 'appointment', defaultTitle: '' },
  bag: { label: 'לתיק ולגן', mode: 'list', placeholder: 'מה להכין?' },
  buy: { label: 'לקנות', mode: 'list', placeholder: 'מה נגמר?' },
};

export const MEMBER_TYPES = {
  baby: { label: 'תינוק או תינוקת', color: '#FFC857', hasBirthDate: true, actions: ['feeding', 'sleep', 'medicine', 'wellBaby', 'diaper', 'buy'], night: true },
  toddler: { label: 'פעוט או פעוטה', color: '#8EC9F5', hasBirthDate: true, actions: ['medicine', 'appointment', 'bag', 'buy'] },
  adult: { label: 'מבוגר', color: '#CDBCF7', hasBirthDate: false, actions: ['appointment'] },
};

export const COLORS = ['#FFC857', '#8EC9F5', '#CDBCF7', '#F7B5A6', '#A6E3E0', '#F3B6DA'];
// Sally, the WhatsApp shopping-list bot. The number is not from Sally's own site:
// if the chat that opens isn't Sally, change it here.
export const SALLY_PHONE = '972559181319';
/** Opens the chat with the items already typed, one per line. She still presses send. */
export const sallyLink = (titles) => `https://wa.me/${SALLY_PHONE}?text=${encodeURIComponent(titles.join('\n'))}`;

export const HOME = 'home'; // the area id for household tasks
