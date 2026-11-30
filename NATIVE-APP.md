# Carver as a full app: the list

Things to build once Carver is a native app (App Store / Play Store), because a web app can't do them.

## Wanted

1. **Lock-screen workout logger** (iPhone Live Activity / Android ongoing notification)
   - While a workout is going, the lock screen shows the current exercise and set, filled in from last week.
   - +/− buttons for reps, and +/− for weight in small steps (1.5 lb).
   - A small line showing the exercise you're on and what's next.
   - Swipe left or right to switch exercises. Finishing the last set moves on to the next exercise you haven't done.

2. **Apple Health, directly** (HealthKit)
   - Replaces the daily Shortcut sync, which only works for one person (js/healthsync.js).
   - One permission prompt, then weight, body fat, lean mass, steps, sleep and workouts come in on their own, as they happen.
   - Something anyone can turn on, not just you.

3. **Fit 8S scale over Bluetooth**
   - Step on the Etekcity Fit 8S and the weigh-in lands in Carver straight away, without going through the VeSync app and Apple Health.
   - Needs CoreBluetooth. The open-source etekcity-esf551-ble library and openScale already decode this scale.
   - Body fat from the scale would still be corrected by your DEXA/InBody scans, the same as now.

## To get there

- **Apple Developer account:** $99 a year, needed to put an app on the App Store.
- **A Mac with Xcode** to build the iPhone app.
- **Google Play account:** $25 once, if Android friends should get it too.
- **Wrap the existing app (Capacitor)** instead of rewriting it. Then add the native pieces above on top.

## Maybe (ideas, not asked for yet)

- Home Screen widgets: today's goal tiles, or your next workout.
- A rest-timer alert that sounds and buzzes with the phone locked.
- Apple Watch: tick sets from your wrist.
