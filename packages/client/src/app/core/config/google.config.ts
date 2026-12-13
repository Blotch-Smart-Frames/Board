import { environment } from '../../../environments/environment';

export const GOOGLE_CONFIG = {
  clientId: environment.google.clientId,
  calendarApiBaseUrl: 'https://www.googleapis.com/calendar/v3',
  calendarId: 'primary',
  // Events alone: CalendarService only creates, edits, deletes and lists events
  // on the primary calendar, so it doesn't need `calendar`'s full access.
  scopes: ['https://www.googleapis.com/auth/calendar.events'],
};

export const getCalendarApiUrl = (path: string) => {
  return `${GOOGLE_CONFIG.calendarApiBaseUrl}${path}`;
};
