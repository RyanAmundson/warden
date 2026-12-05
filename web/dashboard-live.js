import { currentTime, dashboardEvents } from "./heartbeat.js";

export const dashboardLive = (state, heartbeat, { recover, refresh, disconnected }) => {
  let events;
  const received = (event) => {
    if (event.type === "heartbeat" && state.health) {
      const beat = JSON.parse(event.data);
      if (beat) state.health = { ...state.health, heartbeatAt: beat.at };
    }
    heartbeat.received(currentTime());
    if (state.lost) recover();
  };
  const close = () => events?.unsubscribe();
  const connect = () => {
    close();
    let connected = false;
    events = dashboardEvents("/api/events").subscribe((event) => {
      if (event.type === "error") return disconnected(event);
      if (event.type === "heartbeat") return received(event);
      if (event.type !== "open") return refresh(event);
      if (connected && !state.lost) refresh({ type: "projects" });
      received(event);
      connected = true;
    });
  };
  return { close, connect };
};
