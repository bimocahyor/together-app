import fs from 'node:fs/promises';
import path from 'node:path';

const manifestPath = path.resolve('android/app/src/main/AndroidManifest.xml');
const manifest = await fs.readFile(manifestPath, 'utf8');
const permissions = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_LOCATION',
  'android.permission.POST_NOTIFICATIONS'
];
let nextManifest = manifest;
const manifestOpen = nextManifest.match(/<manifest\b[^>]*>/);
if (!manifestOpen) throw new Error('AndroidManifest.xml has no manifest root element.');
const missingPermissions = permissions
  .filter(permission => !nextManifest.includes('android:name="' + permission + '"'))
  .map(permission => '    <uses-permission android:name="' + permission + '" />')
  .join('\n');
if (missingPermissions) nextManifest = nextManifest.replace(manifestOpen[0], manifestOpen[0] + '\n' + missingPermissions);

const serviceDeclaration = [
  '        <service',
  '            android:name="id.bimocahyor.together.TogetherLocationService"',
  '            android:enabled="true"',
  '            android:exported="false"',
  '            android:foregroundServiceType="location"',
  '            android:stopWithTask="false" />'
].join('\n');
if (!nextManifest.includes('id.bimocahyor.together.TogetherLocationService')) {
  nextManifest = nextManifest.replace('</application>', serviceDeclaration + '\n    </application>');
}
await fs.writeFile(manifestPath, nextManifest);

const packagePath = path.resolve('android/app/src/main/java/id/bimocahyor/together');
await fs.mkdir(packagePath, { recursive: true });
await fs.copyFile(path.resolve('native/android/TogetherLocationPlugin.java'), path.join(packagePath, 'TogetherLocationPlugin.java'));
await fs.copyFile(path.resolve('native/android/TogetherLocationService.java'), path.join(packagePath, 'TogetherLocationService.java'));

const mainActivity = 'package id.bimocahyor.together;\n\n' +
'import android.os.Bundle;\n' +
'import com.getcapacitor.BridgeActivity;\n\n' +
'public class MainActivity extends BridgeActivity {\n' +
'    @Override\n' +
'    public void onCreate(Bundle savedInstanceState) {\n' +
'        registerPlugin(TogetherLocationPlugin.class);\n' +
'        super.onCreate(savedInstanceState);\n' +
'    }\n' +
'}\n';
await fs.writeFile(path.join(packagePath, 'MainActivity.java'), mainActivity);
console.log('Together native location service added to the generated Android project.');
