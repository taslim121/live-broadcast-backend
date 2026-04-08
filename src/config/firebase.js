const fs = require("fs");
const path = require("path");
const admin = require("firebase-admin");
const { env } = require("./env");

let firebaseReady = false;

function initFirebase() {
  if (admin.apps.length > 0) {
    firebaseReady = true;
    return;
  }

  if (!env.firebaseServiceAccountPath) {
    console.warn("FIREBASE_SERVICE_ACCOUNT_PATH not set. FCM notifications are disabled.");
    return;
  }

  const resolvedPath = path.resolve(env.firebaseServiceAccountPath);

  if (!fs.existsSync(resolvedPath)) {
    console.warn(`Firebase service account not found at: ${resolvedPath}`);
    return;
  }

  const serviceAccount = require(resolvedPath);

  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
  });

  firebaseReady = true;
  console.log("Firebase Admin initialized");
}

async function sendTopicNotification(payload) {
  if (!firebaseReady) {
    console.warn(
      `[FCM] skipped send. topic=${payload?.topic || "unknown"} reason=firebase_not_initialized`,
    );
    return {
      sent: false,
      reason: "firebase_not_initialized",
    };
  }

  try {
    const normalizedData = Object.fromEntries(
      Object.entries(payload?.data || {}).map(([key, value]) => [key, String(value ?? "")]),
    );
    const finalPayload = {
      ...payload,
      data: normalizedData,
    };

    console.log(
      `[FCM] send request. topic=${finalPayload?.topic || "unknown"} title=${finalPayload?.notification?.title || finalPayload?.data?.title || "n/a"} eventType=${finalPayload?.data?.eventType || "n/a"}`,
    );
    const messageId = await admin.messaging().send(finalPayload);
    console.log(
      `[FCM] send success. topic=${finalPayload?.topic || "unknown"} messageId=${messageId}`,
    );
    return {
      sent: true,
      messageId,
    };
  } catch (error) {
    console.error(
      `[FCM] send error. topic=${payload?.topic || "unknown"} message=${error.message}`,
    );
    return {
      sent: false,
      reason: error.message || "fcm_send_failed",
    };
  }
}

module.exports = {
  initFirebase,
  sendTopicNotification,
};
