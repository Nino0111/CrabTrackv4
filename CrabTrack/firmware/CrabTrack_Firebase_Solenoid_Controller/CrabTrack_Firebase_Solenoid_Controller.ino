/*
  CrabTrack ESP32 Solenoid Test Controller

  S1 = Drain valve 1 (GPIO 16)
  S2 = Drain valve 2 (GPIO 17)
  S3 = Freshwater   (GPIO 18)
  S4 = Saltwater    (GPIO 19)

  Features:
  - Manual ON/OFF controls for all four valves
  - ALL VALVES OFF button
  - Firebase sensor reading
  - Firebase Anonymous Authentication (no email/password)
  - Daily drain schedule using Philippine time (UTC+8)
  - Editable scheduled drain duration
  - Manual valve timeout: 120 seconds
  - EC/settings polling: 2 seconds; automation check: 250 ms
  - S3/S4 mutual-exclusion interlock
  - Automatic salinity control with Firebase MIN/MAX settings

  Required library:
  ArduinoJson by Benoit Blanchon

  IMPORTANT:
  - Test with water supply isolated first.
  - No pump interlock is implemented.
  - Schedule settings reset after reboot.
*/

#include <WiFi.h>
#include <WebServer.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <ArduinoJson.h>
#include <time.h>
#include <math.h>

// =====================================================
// 1. WIFI SETTINGS
// =====================================================

const char* WIFI_SSID = "CrabTrack";
const char* WIFI_PASSWORD = "Crabs123";

// =====================================================
// 2. RELAY SETTINGS
// =====================================================

const uint8_t SOLENOID_PIN[5] = {
  255, 16, 17, 18, 19
};

const bool RELAY_ACTIVE_LOW = true;

// =====================================================
// 3. FIREBASE SETTINGS
// =====================================================

const char* FIREBASE_BASE =
  "https://crabtrack-1e256-default-rtdb.asia-southeast1.firebasedatabase.app";

const char* FIREBASE_NODE2_PATH = "/crab_monitor/node2";
const char* FIREBASE_API_KEY = "AIzaSyBBwmx81dJMxA8EBFDAGCiAwRbKjpebp5w";
// Uses Firebase Anonymous Authentication. No email/password is required.
const char* SOLENOID_ROOT = "/solenoid_control";
const unsigned long FIREBASE_POLL_MS = 2000UL;
const unsigned long COMMAND_POLL_MS = 1000UL;

// =====================================================
// 4. SAFETY SETTINGS
// =====================================================

// Manual valve maximum ON time: 120 seconds.
const unsigned long MAX_VALVE_ON_MS = 120000UL;

// Salinity automation is configured remotely and defaults OFF.
// The Firebase node2.ec value must be calibrated and confirmed as mS/cm first.
bool salinityAutoEnabled = false;
float minEc = 10.0f;
float maxEc = 100.0f;
unsigned long salinityMaxRunMs = 30000UL;
unsigned long salinityCooldownMs = 60000UL;
unsigned long salinityCooldownUntil = 0;
unsigned long lastSalinitySettingsPoll = 0;
unsigned long lastSalinityControlCheck = 0;
int autoSalinityValve = 0; // 3=freshwater, 4=saltwater

// =====================================================
// 5. SERVER AND STATES
// =====================================================

WebServer server(80);

bool valveOn[5] = {
  false, false, false, false, false
};

unsigned long valveStarted[5] = {
  0, 0, 0, 0, 0
};

// Maximum ON duration for each valve.
unsigned long valveMaxOnMs[5] = {
  0,
  MAX_VALVE_ON_MS,
  MAX_VALVE_ON_MS,
  MAX_VALVE_ON_MS,
  MAX_VALVE_ON_MS
};

// Firebase status.
float firebaseReading = NAN;
bool firebaseOK = false;

String firebaseField = "Not read";
String firebaseError = "Waiting for first reading";

unsigned long lastFirebasePoll = 0;
unsigned long lastCommandPoll = 0;
unsigned long lastStatusWrite = 0;
String firebaseIdToken = "";
String firebaseRefreshToken = "";
unsigned long tokenIssuedAt = 0;
String lastCommandId = "";
String lastCommandResult = "Waiting for command";
bool lastCommandOk = true;

// Daily drain schedule.
int drainHour = 6;
int drainMinute = 0;

// Editable scheduled drain duration.
// Default: 120 seconds = 2 minutes.
unsigned long drainDurationSeconds = 120UL;

int lastDrainDay = -1;
bool scheduleEnabled = false;

// =====================================================
// 6. RELAY CONTROL
// =====================================================

void writeRelay(int ch, bool on) {
  digitalWrite(
    SOLENOID_PIN[ch],
    on
      ? (RELAY_ACTIVE_LOW ? LOW : HIGH)
      : (RELAY_ACTIVE_LOW ? HIGH : LOW)
  );
}

void setValve(int ch, bool on) {
  if (ch < 1 || ch > 4) {
    return;
  }

  // If already in the requested state, do nothing.
  if (valveOn[ch] == on) {
    return;
  }

  // Never allow freshwater and saltwater simultaneously.
  if (on && ch == 3 && valveOn[4]) {
    Serial.println(
      "BLOCKED: S3 cannot open while S4 is ON."
    );
    return;
  }

  if (on && ch == 4 && valveOn[3]) {
    Serial.println(
      "BLOCKED: S4 cannot open while S3 is ON."
    );
    return;
  }

  writeRelay(ch, on);

  if (on) {
    valveStarted[ch] = millis();

    // Manual activations default to 120 seconds.
    // The scheduled drain overrides this when triggered.
    valveMaxOnMs[ch] = MAX_VALVE_ON_MS;
  } else {
    valveMaxOnMs[ch] = MAX_VALVE_ON_MS;
  }

  valveOn[ch] = on;

  Serial.printf(
    "S%d %s\n",
    ch,
    on ? "ON" : "OFF"
  );
}

void allOff() {
  for (int ch = 1; ch <= 4; ch++) {
    writeRelay(ch, false);
    valveOn[ch] = false;
    valveMaxOnMs[ch] = MAX_VALVE_ON_MS;
  }

  Serial.println("ALL VALVES OFF");
}

// =====================================================
// 7. FIREBASE READING
// =====================================================

// Firebase Anonymous Authentication. This creates/reuses an anonymous
// Firebase user without an email address or password.
bool firebaseSignIn() {
  if (WiFi.status() != WL_CONNECTED) return false;
  WiFiClientSecure client;
  client.setInsecure(); // Prototype: use certificate validation for production.
  HTTPClient http;
  String url = String("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=") + FIREBASE_API_KEY;
  if (!http.begin(client, url)) return false;
  http.addHeader("Content-Type", "application/json");
  DynamicJsonDocument req(128);
  req["returnSecureToken"] = true;
  String body;
  serializeJson(req, body);
  int code = http.POST(body);
  String response = http.getString();
  http.end();
  if (code != 200) {
    Serial.printf("Firebase anonymous sign-in failed: HTTP %d\n", code);
    Serial.println(response);
    return false;
  }
  DynamicJsonDocument doc(2048);
  if (deserializeJson(doc, response)) return false;
  firebaseIdToken = doc["idToken"].as<String>();
  firebaseRefreshToken = doc["refreshToken"].as<String>();
  tokenIssuedAt = millis();
  Serial.printf("Firebase anonymous authentication successful. UID: %s\n",
                doc["localId"].as<const char*>());
  return firebaseIdToken.length() > 0 && firebaseRefreshToken.length() > 0;
}

bool refreshFirebaseToken() {
  if (WiFi.status() != WL_CONNECTED || !firebaseRefreshToken.length()) return false;
  WiFiClientSecure client;
  client.setInsecure(); // Prototype: use certificate validation for production.
  HTTPClient http;
  String url = String("https://securetoken.googleapis.com/v1/token?key=") + FIREBASE_API_KEY;
  if (!http.begin(client, url)) return false;
  http.addHeader("Content-Type", "application/x-www-form-urlencoded");
  String body = "grant_type=refresh_token&refresh_token=" + firebaseRefreshToken;
  int code = http.POST(body);
  String response = http.getString();
  http.end();
  if (code != 200) {
    Serial.printf("Firebase token refresh failed: HTTP %d\n", code);
    Serial.println(response);
    firebaseIdToken = "";
    return false;
  }
  DynamicJsonDocument doc(2048);
  if (deserializeJson(doc, response)) return false;
  firebaseIdToken = doc["id_token"].as<String>();
  firebaseRefreshToken = doc["refresh_token"].as<String>();
  tokenIssuedAt = millis();
  Serial.println("Firebase anonymous token refreshed.");
  return firebaseIdToken.length() > 0;
}

bool ensureFirebaseAuth() {
  if (firebaseIdToken.length() && millis() - tokenIssuedAt < 3000000UL) return true;
  if (firebaseRefreshToken.length() && refreshFirebaseToken()) return true;
  firebaseIdToken = "";
  firebaseRefreshToken = "";
  return firebaseSignIn();
}

bool firebaseGetJson(const String& path, DynamicJsonDocument& doc) {
  if (!ensureFirebaseAuth()) return false;
  WiFiClientSecure client; client.setInsecure();
  HTTPClient http;
  String url = String(FIREBASE_BASE) + path + ".json?auth=" + firebaseIdToken;
  if (!http.begin(client, url)) return false;
  http.setTimeout(6000);
  int code = http.GET(); String payload = http.getString(); http.end();
  if (code != HTTP_CODE_OK) {
    if (code == 401 || code == 403) firebaseIdToken = "";
    return false;
  }
  return !deserializeJson(doc, payload);
}

bool firebasePutJson(const String& path, JsonDocument& doc) {
  if (!ensureFirebaseAuth()) return false;
  WiFiClientSecure client; client.setInsecure();
  HTTPClient http;
  String url = String(FIREBASE_BASE) + path + ".json?auth=" + firebaseIdToken;
  if (!http.begin(client, url)) return false;
  http.addHeader("Content-Type", "application/json");
  http.setTimeout(6000);
  String payload; serializeJson(doc, payload);
  int code = http.PUT(payload); http.end();
  if (code == 401 || code == 403) firebaseIdToken = "";
  return code >= 200 && code < 300;
}

void publishSolenoidStatus() {
  if (millis() - lastStatusWrite < 5000UL) return;
  lastStatusWrite = millis();
  DynamicJsonDocument status(1024);
  status["lastSeen"] = (uint64_t)time(nullptr) * 1000ULL;
  status["online"] = true;
  JsonObject valves = status.createNestedObject("valves");
  for (int ch=1; ch<=4; ch++) valves[String("s")+ch] = valveOn[ch];
  status["lastCommandResult"] = lastCommandResult;
  status["lastCommandOk"] = lastCommandOk;
  status["salinityAutoEnabled"] = salinityAutoEnabled;
  status["salinityMinEc"] = minEc;
  status["salinityMaxEc"] = maxEc;
  status["salinityAutoValve"] = autoSalinityValve;
  status["salinityCooldownActive"] = (long)(millis() - salinityCooldownUntil) < 0;
  status["salinityMaxRunSeconds"] = salinityMaxRunMs / 1000UL;
  status["salinityCooldownMinutes"] = salinityCooldownMs / 60000UL;
  if (firebaseOK && isfinite(firebaseReading)) {
    JsonObject sensor = status.createNestedObject("sensor");
    sensor["ec"] = firebaseReading; sensor["field"] = firebaseField;
  }
  if (!firebasePutJson(String(SOLENOID_ROOT)+"/status", status)) Serial.println("Failed to publish solenoid status.");
}

void pollSolenoidCommand() {
  if (millis() - lastCommandPoll < COMMAND_POLL_MS) return;
  lastCommandPoll = millis();
  DynamicJsonDocument doc(1024);
  if (!firebaseGetJson(String(SOLENOID_ROOT)+"/command", doc)) return;
  if (doc.isNull()) return;
  String id = doc["id"] | "";
  if (!id.length() || id == lastCommandId) return;
  lastCommandId = id;
  String action = doc["action"] | "";
  lastCommandOk = true;
  if (action == "all_off") {
    allOff(); lastCommandResult = "ALL VALVES OFF executed";
  } else if (action == "valve") {
    int ch = doc["channel"] | 0;
    bool state = doc["state"] | false;
    if (ch < 1 || ch > 4) { lastCommandOk=false; lastCommandResult="Rejected invalid valve channel"; }
    else if (state && ch == 3 && valveOn[4]) { lastCommandOk=false; lastCommandResult="Blocked: S4 is ON; S3 not opened"; }
    else if (state && ch == 4 && valveOn[3]) { lastCommandOk=false; lastCommandResult="Blocked: S3 is ON; S4 not opened"; }
    else { setValve(ch, state); lastCommandResult = String("S")+ch+(state?" ON executed":" OFF executed"); }
  } else { lastCommandOk=false; lastCommandResult="Rejected unknown command"; }
  Serial.println(lastCommandResult);
  lastStatusWrite = 0;
  publishSolenoidStatus();
}

void pollSolenoidSchedule() {
  static unsigned long lastSchedulePoll = 0;
  if (millis() - lastSchedulePoll < 5000UL) return;
  lastSchedulePoll = millis();
  DynamicJsonDocument doc(512);
  if (!firebaseGetJson(String(SOLENOID_ROOT)+"/schedule", doc) || doc.isNull()) return;
  int h = doc["hour"] | drainHour;
  int m = doc["minute"] | drainMinute;
  unsigned long dur = doc["durationSeconds"] | drainDurationSeconds;
  if (h >= 0 && h <= 23 && m >= 0 && m <= 59 && dur >= 1 && dur <= 86400) {
    drainHour = h; drainMinute = m; drainDurationSeconds = dur;
    scheduleEnabled = doc["enabled"] | false;
  }
}

void pollSalinitySettings() {
  if (millis() - lastSalinitySettingsPoll < 2000UL) return;
  lastSalinitySettingsPoll = millis();
  DynamicJsonDocument doc(768);
  if (!firebaseGetJson(String(SOLENOID_ROOT) + "/salinity", doc) || doc.isNull()) {
    Serial.println("[SALINITY] Could not read /solenoid_control/salinity from Firebase.");
    return;
  }

  bool enabled = doc["enabled"] | false;
  float minimum = doc["minEc"] | 10.0f;
  float maximum = doc["maxEc"] | 100.0f;
  unsigned long maxRun = doc["maxRunSeconds"] | 30UL;
  unsigned long cooldown = doc["cooldownMinutes"] | 1UL;

  if (!isfinite(minimum) || !isfinite(maximum) || minimum < 0.0f || maximum > 1000.0f || minimum >= maximum || maxRun < 5 || maxRun > 120 || cooldown < 1 || cooldown > 240) {
    Serial.printf("[SALINITY] Invalid settings received: enabled=%d min=%.3f max=%.3f maxRun=%lu cooldown=%lu\n", enabled, minimum, maximum, maxRun, cooldown);
    return;
  }

  bool changed = enabled != salinityAutoEnabled || minimum != minEc || maximum != maxEc || maxRun * 1000UL != salinityMaxRunMs || cooldown * 60000UL != salinityCooldownMs;
  salinityAutoEnabled = enabled;
  minEc = minimum;
  maxEc = maximum;
  salinityMaxRunMs = maxRun * 1000UL;
  salinityCooldownMs = cooldown * 60000UL;

  if (changed) {
    Serial.printf("[SALINITY] Settings synced: %s | MIN=%.3f | MAX=%.3f | maxRun=%lu sec | cooldown=%lu min\n", salinityAutoEnabled ? "ENABLED" : "DISABLED", minEc, maxEc, salinityMaxRunMs / 1000UL, salinityCooldownMs / 60000UL);
  }

  if (!salinityAutoEnabled && autoSalinityValve) {
    setValve(autoSalinityValve, false);
    autoSalinityValve = 0;
  }
}

void runSalinityAutomation() {
  if (millis() - lastSalinityControlCheck < 250UL) return;
  lastSalinityControlCheck = millis();
  if (!salinityAutoEnabled) return;

  // Fail closed whenever the sensor or Wi-Fi is unavailable.
  if (!firebaseOK || !isfinite(firebaseReading) || WiFi.status() != WL_CONNECTED) {
    if (autoSalinityValve) {
      setValve(autoSalinityValve, false);
      autoSalinityValve = 0;
      salinityCooldownUntil = millis() + salinityCooldownMs;
    }
    return;
  }

  // Stop when the EC reading re-enters the configured safe range.
  // Only one dosing valve can ever be open at once.
  if (autoSalinityValve) {
    bool targetReached = (autoSalinityValve == 4) ? (firebaseReading >= minEc) : (firebaseReading <= maxEc);
    if (targetReached || !valveOn[autoSalinityValve]) {
      setValve(autoSalinityValve, false);
      autoSalinityValve = 0;
      salinityCooldownUntil = millis() + salinityCooldownMs;
    }
    return;
  }
  if ((long)(millis() - salinityCooldownUntil) < 0) return;

  // Use the same MIN/MAX thresholds configured on Dashboard -> Alerts.
  // Below MIN -> saltwater S4; above MAX -> freshwater S3; in range -> both OFF.
  int requested = firebaseReading < minEc ? 4 :
                  (firebaseReading > maxEc ? 3 : 0);
  if (!requested) return;
  if (valveOn[3] || valveOn[4]) return;
  setValve(requested, true);
  if (valveOn[requested]) {
    autoSalinityValve = requested;
    valveMaxOnMs[requested] = salinityMaxRunMs;
    Serial.printf("[SALINITY AUTO] S%d ON at EC %.3f; limit %.3f; max %lu sec\n", requested, firebaseReading, (requested == 4 ? minEc : maxEc), salinityMaxRunMs / 1000UL);
  }
}

void readFirebase() {
  if (WiFi.status() != WL_CONNECTED) {
    firebaseOK = false;
    firebaseError = "Wi-Fi disconnected";
    Serial.println("[EC] Wi-Fi disconnected; salinity automation fails safe.");
    return;
  }

  // Read the exact node that publishes { ec, temp, voltage }.
  // firebaseGetJson appends .json and adds the anonymous-auth token.
  DynamicJsonDocument doc(2048);
  if (!firebaseGetJson(FIREBASE_NODE2_PATH, doc)) {
    firebaseOK = false;
    firebaseError = "Firebase read failed at /crab_monitor/node2 (check RTDB rules/auth)";
    Serial.println("[EC] Firebase read failed: /crab_monitor/node2");
    return;
  }

  JsonVariant value = doc["ec"];
  if (!value.is<float>() && !value.is<int>() && !value.is<double>()) {
    value = doc["EC"];
  }
  if (!value.is<float>() && !value.is<int>() && !value.is<double>()) {
    firebaseOK = false;
    firebaseError = "No numeric ec field at /crab_monitor/node2";
    Serial.println("[EC] Missing numeric field 'ec'. Expected /crab_monitor/node2/ec");
    return;
  }

  const float nextReading = value.as<float>();
  if (!isfinite(nextReading) || nextReading < 0.0f || nextReading > 1000.0f) {
    firebaseOK = false;
    firebaseError = "EC reading outside sanity limits";
    Serial.printf("[EC] Rejected invalid reading: %.3f\n", nextReading);
    return;
  }

  firebaseReading = nextReading;
  firebaseField = "crab_monitor/node2/ec";
  firebaseOK = true;
  firebaseError = "EC received; confirm calibration and units";

  Serial.printf("[EC] LIVE: %.3f | field=%s | temp=", firebaseReading, firebaseField.c_str());
  if (doc["temp"].is<float>() || doc["temp"].is<int>() || doc["temp"].is<double>()) {
    Serial.printf("%.2f C", doc["temp"].as<float>());
  } else if (doc["temperature"].is<float>() || doc["temperature"].is<int>() || doc["temperature"].is<double>()) {
    Serial.printf("%.2f C", doc["temperature"].as<float>());
  } else {
    Serial.print("not provided");
  }
  Serial.println();
}


extern bool timeSynced;

String page() {
  String html;
  html.reserve(7000);

  html += F("<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>");
  html += F("<meta http-equiv='refresh' content='10'><title>CrabTrack Solenoid Controller</title>");
  html += F("<style>"
            "body{font-family:Arial,sans-serif;background:#f3f6f8;color:#17212b;margin:0;padding:18px}"
            ".wrap{max-width:850px;margin:auto}.card{background:white;padding:18px;margin:12px 0;border-radius:12px;box-shadow:0 2px 8px #0001}"
            "h1{font-size:24px;margin:4px 0 14px}.muted{color:#607080;font-size:14px}"
            ".grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}"
            ".valve{border:1px solid #dce3e8;border-radius:10px;padding:14px}"
            ".on{color:#16834a;font-weight:bold}.off{color:#b33;font-weight:bold}"
            "a.btn{display:inline-block;text-decoration:none;color:white;background:#1769aa;padding:10px 14px;border-radius:7px;margin:5px 4px 0 0}"
            "a.stop{background:#b3261e}input{padding:9px;border:1px solid #ccd5dc;border-radius:6px;margin:5px}"
            "button{padding:10px 14px;border:0;border-radius:7px;background:#1769aa;color:white}"
            "code{overflow-wrap:anywhere}"
            "</style></head><body><div class='wrap'>");

  html += F("<h1>CrabTrack Solenoid Controller</h1>");
  html += F("<p class='muted'>ESP32 local controller | S1-S4 relay status | Auto refresh: 10 seconds</p>");

  html += F("<div class='card'><h2>Node 2 EC / Salinity Sensor</h2><p>Firebase path: <code>/crab_monitor/node2/ec</code></p>");
  html += F("<p><b>Reading:</b> ");
  if (firebaseOK && isfinite(firebaseReading)) {
    html += String(firebaseReading, 3);
    html += F(" (EC value)");
  } else {
    html += F("Unavailable");
  }
  html += F("</p><p><b>Source:</b> ");
  html += firebaseField;
  html += F("</p><p><b>Firebase:</b> ");
  html += firebaseOK ? F("<span class='on'>Connected / reading received</span>") : F("<span class='off'>Not available</span>");
  html += F("</p><p class='muted'>");
  html += firebaseError;
  html += F("</p><p><b>Automatic salinity control:</b> ");
  html += salinityAutoEnabled ? F("Enabled in Firebase settings") : F("Disabled");
  html += F("</p></div>");

  html += F("<div class='card'><h2>Valve Controls</h2><div class='grid'>");
  for (int ch = 1; ch <= 4; ch++) {
    html += F("<div class='valve'><h3>S");
    html += String(ch);
    html += F("</h3><p>");
    if (ch == 1) html += F("Drain valve 1");
    if (ch == 2) html += F("Drain valve 2");
    if (ch == 3) html += F("Freshwater");
    if (ch == 4) html += F("Saltwater");
    html += F("</p><p>Status: ");
    html += valveOn[ch] ? F("<span class='on'>ON</span>") : F("<span class='off'>OFF</span>");
    html += F("</p>");
    html += F("<a class='btn' href='/valve?ch=");
    html += String(ch);
    html += F("&state=open'>OPEN</a><a class='btn stop' href='/valve?ch=");
    html += String(ch);
    html += F("&state=close'>CLOSE</a></div>");
  }
  html += F("</div><p><a class='btn stop' href='/off'>ALL VALVES OFF</a></p>");
  html += F("<p class='muted'>S3 and S4 cannot be ON at the same time. Manual valve timeout: 120 seconds.</p></div>");

  html += F("<div class='card'><h2>Daily Drain Schedule</h2><form action='/schedule' method='get'>");
  html += F("<label>Time (Philippine time): <input type='time' name='time' value='");
  if (drainHour < 10) html += '0';
  html += String(drainHour);
  html += ':';
  if (drainMinute < 10) html += '0';
  html += String(drainMinute);
  html += F("'></label><br><label>Duration (seconds): <input type='number' name='duration' min='1' max='86400' value='");
  html += String(drainDurationSeconds);
  html += F("'></label><br><label><input type='checkbox' name='enabled' value='1'");
  if (scheduleEnabled) html += F(" checked");
  html += F("> Enable daily drain schedule</label><br><button type='submit'>Save Schedule</button></form>");
  html += F("<p class='muted'>When enabled and Philippine time is synchronized, S1 and S2 open at the selected time for the selected duration.</p>");
  html += F("<p>Time sync: ");
  html += timeSynced ? F("<span class='on'>Synchronized</span>") : F("<span class='off'>Not synchronized</span>");
  html += F(" <a class='btn' href='/sync'>Sync Time</a></p></div>");

  html += F("<div class='card'><h2>Firebase Command Status</h2><p>");
  html += lastCommandResult;
  html += F("</p><p class='muted'>");
  html += lastCommandOk ? F("Last command accepted") : F("Last command rejected");
  html += F("</p></div>");

  html += F("<p class='muted'>Safety: test with water isolated. This controller does not coordinate with the pump controller.</p>");
  html += F("</div></body></html>");
  return html;
}

void handleRoot() {
  server.send(200, "text/html", page());
}

void handleValve() {
  if (!server.hasArg("ch") ||
      !server.hasArg("state")) {

    server.send(
      400,
      "text/plain",
      "Missing valve number or state"
    );
    return;
  }

  int ch = server.arg("ch").toInt();
  String state = server.arg("state");

  if (ch < 1 || ch > 4) {
    server.send(400, "text/plain", "Invalid valve number");
    return;
  }

  if (state == "open") {
    if (ch == 3 && valveOn[4]) {
      server.send(
        409,
        "text/html",
        "<h3>S3 not opened</h3>"
        "<p>S4 saltwater is ON. Turn S4 OFF first.</p>"
        "<p><a href='/'>Back to controller</a></p>"
      );
      return;
    }

    if (ch == 4 && valveOn[3]) {
      server.send(
        409,
        "text/html",
        "<h3>S4 not opened</h3>"
        "<p>S3 freshwater is ON. Turn S3 OFF first.</p>"
        "<p><a href='/'>Back to controller</a></p>"
      );
      return;
    }

    setValve(ch, true);

  } else if (state == "close") {
    setValve(ch, false);

  } else {
    server.send(400, "text/plain", "Invalid valve state");
    return;
  }

  server.sendHeader("Location", "/");
  server.send(303, "text/plain", "");
}

void handleOff() {
  allOff();

  server.sendHeader("Location", "/");
  server.send(303, "text/plain", "");
}

void handleSchedule() {
  // Read scheduled time.
  if (server.hasArg("time")) {
    String t = server.arg("time");
    int colon = t.indexOf(':');

    if (colon > 0) {
      int h = t.substring(0, colon).toInt();
      int m = t.substring(colon + 1).toInt();

      if (h >= 0 && h < 24 &&
          m >= 0 && m < 60) {
        drainHour = h;
        drainMinute = m;
      }
    }
  }

  // Read editable duration in seconds.
  if (server.hasArg("duration")) {
    String durationText = server.arg("duration");
    bool digitsOnly = durationText.length() > 0;

    for (unsigned int i = 0; i < durationText.length(); i++) {
      if (!isDigit(durationText[i])) {
        digitsOnly = false;
        break;
      }
    }

    if (digitsOnly) {
      unsigned long seconds =
        strtoul(durationText.c_str(), nullptr, 10);

      if (seconds >= 1UL && seconds <= 86400UL) {
        drainDurationSeconds = seconds;
      }
    }
  }

  // Checkbox is present only when enabled.
  scheduleEnabled = server.hasArg("enabled");

  // Allow the newly saved schedule to be tested again today.
  lastDrainDay = -1;

  server.sendHeader("Location", "/");
  server.send(303, "text/plain", "");
}

// =====================================================
// 10. TIME SYNC
// =====================================================

bool timeSynced = false;
unsigned long lastNtpAttempt = 0;
const unsigned long NTP_RETRY_MS = 60000UL;

bool syncPhilippineTime() {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("Cannot sync time: Wi-Fi disconnected.");
    timeSynced = false;
    return false;
  }

  Serial.println("Attempting Philippine time sync...");

  configTime(
    8 * 3600,
    0,
    "time.google.com",
    "pool.ntp.org",
    "time.nist.gov"
  );

  struct tm timeInfo;
  unsigned long start = millis();

  while (millis() - start < 15000UL) {
    if (getLocalTime(&timeInfo, 1000) &&
        timeInfo.tm_year >= (2024 - 1900)) {

      timeSynced = true;

      Serial.printf(
        "Time synced: %04d-%02d-%02d %02d:%02d:%02d\n",
        timeInfo.tm_year + 1900,
        timeInfo.tm_mon + 1,
        timeInfo.tm_mday,
        timeInfo.tm_hour,
        timeInfo.tm_min,
        timeInfo.tm_sec
      );

      return true;
    }

    delay(250);
  }

  timeSynced = false;
  Serial.println("NTP sync failed; will retry.");
  return false;
}

void handleSync() {
  bool success = syncPhilippineTime();

  if (success) {
    server.send(
      200,
      "text/html",
      "<h3>Time synchronized!</h3>"
      "<p><a href='/'>Back to controller</a></p>"
    );
  } else {
    server.send(
      503,
      "text/html",
      "<h3>Time sync failed</h3>"
      "<p>Check Wi-Fi and internet access, then retry.</p>"
      "<p><a href='/'>Back to controller</a></p>"
    );
  }
}

// =====================================================
// 11. SETUP
// =====================================================

void setup() {
  Serial.begin(115200);

  // Configure relays and set them OFF immediately.
  for (int ch = 1; ch <= 4; ch++) {
    digitalWrite(
      SOLENOID_PIN[ch],
      RELAY_ACTIVE_LOW ? HIGH : LOW
    );

    pinMode(SOLENOID_PIN[ch], OUTPUT);

    writeRelay(ch, false);

    valveOn[ch] = false;
  }

  Serial.println();
  Serial.println("CrabTrack Solenoid Test Starting...");

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  Serial.print("Connecting to Wi-Fi");

  unsigned long wifiStart = millis();

  while (WiFi.status() != WL_CONNECTED &&
         millis() - wifiStart < 20000UL) {
    delay(500);
    Serial.print(".");
  }

  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("Wi-Fi connected.");
    Serial.print("Open this address: http://");
    Serial.println(WiFi.localIP());

    syncPhilippineTime();
  } else {
    Serial.println("Wi-Fi connection failed.");
    Serial.println("All valves remain OFF.");
  }

  server.on("/", HTTP_GET, handleRoot);
  server.on("/valve", HTTP_GET, handleValve);
  server.on("/off", HTTP_GET, handleOff);
  server.on("/schedule", HTTP_GET, handleSchedule);
  server.on("/sync", HTTP_GET, handleSync);

  server.begin();

  if (WiFi.status() == WL_CONNECTED) {
    firebaseSignIn();
    readFirebase();
  }

  lastFirebasePoll = millis();
  lastNtpAttempt = millis();

  Serial.println("Web server started.");
  Serial.println("Manual valve timeout: 120 seconds.");
  Serial.println("S3/S4 mutual-exclusion interlock is active.");
}

// =====================================================
// 12. MAIN LOOP
// =====================================================

void loop() {
  server.handleClient();

  // Retry time sync every 60 seconds until successful.
  if (WiFi.status() == WL_CONNECTED &&
      !timeSynced &&
      millis() - lastNtpAttempt >= NTP_RETRY_MS) {

    lastNtpAttempt = millis();
    syncPhilippineTime();
  }

  // Process authenticated commands and schedule from Firebase.
  if (WiFi.status() == WL_CONNECTED) {
    pollSolenoidCommand();
    pollSolenoidSchedule();
    pollSalinitySettings();
    publishSolenoidStatus();
  }

  // Poll Firebase periodically.
  if (millis() - lastFirebasePoll >= FIREBASE_POLL_MS) {
    lastFirebasePoll = millis();

    if (WiFi.status() == WL_CONNECTED) {
      readFirebase();
    } else {
      firebaseOK = false;
      firebaseError = "Wi-Fi disconnected";
    }
  }

  // Automatic salinity adjustment (S3/S4) with sensor fail-safe and cooldown.
  runSalinityAutomation();

  // Automatic valve shutoff.
  // Manual activations: 120 seconds.
  // Scheduled S1/S2 activations: selected dashboard duration.
  for (int ch = 1; ch <= 4; ch++) {
    if (valveOn[ch] &&
        millis() - valveStarted[ch] >= valveMaxOnMs[ch]) {

      Serial.printf(
        "Safety timeout: S%d turning OFF.\n",
        ch
      );

      setValve(ch, false);
      if (autoSalinityValve == ch) {
        autoSalinityValve = 0;
        salinityCooldownUntil = millis() + salinityCooldownMs;
      }
    }
  }

  // Daily drain schedule; only run when time is synchronized.
  if (scheduleEnabled && timeSynced) {
    struct tm timeInfo;

    if (getLocalTime(&timeInfo, 10)) {
      if (timeInfo.tm_hour == drainHour &&
          timeInfo.tm_min == drainMinute &&
          timeInfo.tm_yday != lastDrainDay) {

        // Record the day to prevent repeated triggering
        // during the same scheduled minute.
        lastDrainDay = timeInfo.tm_yday;

        Serial.println("Daily drain schedule triggered.");

        setValve(1, true);
        setValve(2, true);

        // Apply selected duration to valves that actually opened.
        unsigned long scheduledDurationMs =
          drainDurationSeconds * 1000UL;

        if (valveOn[1]) {
          valveMaxOnMs[1] = scheduledDurationMs;
        }

        if (valveOn[2]) {
          valveMaxOnMs[2] = scheduledDurationMs;
        }

        Serial.printf(
          "Scheduled drain duration: %lu seconds\n",
          drainDurationSeconds
        );
      }
    }
  }

  // If Wi-Fi disconnects, turn all valves OFF.
  static bool wasConnected = false;

  bool connected = (WiFi.status() == WL_CONNECTED);

  if (wasConnected && !connected) {
    Serial.println("Wi-Fi lost: forcing all valves OFF.");
    allOff();
    timeSynced = false;
  }

  wasConnected = connected;
}