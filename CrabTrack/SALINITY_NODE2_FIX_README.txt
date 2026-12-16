CRABTRACK NODE 2 EC / SALINITY INTEGRATION FIX

WHAT CHANGED
1. The solenoid ESP32 now reads the exact Firebase node /crab_monitor/node2.json.
2. It extracts the lowercase ec field first (and uppercase EC as a fallback).
3. Serial Monitor prints the live EC reading and Node 2 temperature.
4. The existing CrabTrack website's Admin > Solenoids panel now listens directly to /crab_monitor/node2 and displays live EC and temperature. This is part of the existing website, not a separate web page.
5. The existing Alerts MIN/MAX thresholds continue to sync to /solenoid_control/salinity, and the solenoid firmware reads those settings.
6. The existing S3/S4 mutual-exclusion, timeouts, command controls, and status reporting are retained.

FIREBASE SENSOR DATA EXPECTED
/crab_monitor/node2 = { ec: 11.5, temp: 28.6, voltage: 0.325 }

FIREBASE CONTROL DATA
/solenoid_control/salinity = { enabled, minEc, maxEc, maxRunSeconds, cooldownMinutes }

IMPORTANT SETUP
- Replace YOUR_WIFI_NAME and YOUR_WIFI_PASSWORD in the .ino.
- Confirm the Firebase API key and database URL match your Firebase project. The URL in this sketch is the URL you confirmed.
- Enable Firebase Authentication > Anonymous.
- RTDB rules must allow authenticated anonymous users to read /crab_monitor/node2 and read/write /solenoid_control/status. The website admin account must be allowed to read/write /solenoid_control/command, /schedule, and /salinity. Do not make the entire database publicly writable.
- GPIO assignments in this sketch are S1=16, S2=17, S3=18, S4=19, active-low. Confirm these match your actual relay wiring before powering valves.
- Automatic salinity adjustment remains OFF by default. Confirm EC sensor calibration and the meaning/unit of ec before enabling. An EC value is not automatically ppt salinity.
- Test with water supply isolated first. This sketch has no pump interlock.

INSTALL
Open firmware/CrabTrack_Firebase_Solenoid_Controller/CrabTrack_Firebase_Solenoid_Controller.ino in Arduino IDE. Install ESP32 board support and ArduinoJson. Upload to the solenoid ESP32.
