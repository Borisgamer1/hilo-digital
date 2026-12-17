declare const Peer: any;

interface Window {
  HILO_PEER_CONFIG?: any;
  HILO_JOIN_BASE?: string;
  HILO_ICE_SERVERS?: any[];
  HILO_RELAY_URL?: string;
  HILO_DISABLE_RELAY?: boolean;
  webkitAudioContext?: typeof AudioContext;
}
