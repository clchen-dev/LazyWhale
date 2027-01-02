import { tr } from '../lib/i18n';

/** LazyWhale onto an iPhone's home screen, then its notifications: the same steps on the Mac's page and on the phone. */
export function HomeScreenSteps() {
  return (
    <ol className="pa-how">
      <li>{tr('homeScreen.tapShare')}</li>
      <li>{tr('homeScreen.addIt')}</li>
      <li>{tr('homeScreen.openItThere')}</li>
      <li>{tr('homeScreen.allow')}</li>
    </ol>
  );
}
