/// <reference types="vite/client" />
import license from '../../../LICENSE?raw';
import manifest from '../../../package.json';
import info0 from '../../node_modules/react/package.json';
import text0 from '../../node_modules/react/LICENSE?raw';
import info1 from '../../node_modules/react-dom/package.json';
import text1 from '../../node_modules/react-dom/LICENSE?raw';
import info2 from '../../node_modules/scheduler/package.json';
import text2 from '../../node_modules/scheduler/LICENSE?raw';
import info3 from '../../node_modules/lucide-react/package.json';
import text3 from '../../node_modules/lucide-react/LICENSE?raw';
import info4 from '../../../node_modules/ws/package.json';
import text4 from '../../../node_modules/ws/LICENSE?raw';
import info5 from '../../../node_modules/zod/package.json';
import text5 from '../../../node_modules/zod/LICENSE?raw';
import info6 from '../../../node_modules/yaml/package.json';
import text6 from '../../../node_modules/yaml/LICENSE?raw';
import info7 from '../../../node_modules/playwright-core/package.json';
import text7 from '../../../node_modules/playwright-core/LICENSE?raw';

export const licenses = [
  { name: 'OmniKernel Agent', version: manifest.version, license },
  { name: info0.name, version: info0.version, license: text0 },
  { name: info1.name, version: info1.version, license: text1 },
  { name: info2.name, version: info2.version, license: text2 },
  { name: info3.name, version: info3.version, license: text3 },
  { name: info4.name, version: info4.version, license: text4 },
  { name: info5.name, version: info5.version, license: text5 },
  { name: info6.name, version: info6.version, license: text6 },
  { name: info7.name, version: info7.version, license: text7 }
];
