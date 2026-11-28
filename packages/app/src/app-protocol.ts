import { protocol } from 'electron';

export const appOrigin = 'app://glink';
export const appUrl = `${appOrigin}/`;

export function registerAppScheme() {
  protocol.registerSchemesAsPrivileged([{
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  }]);
}
