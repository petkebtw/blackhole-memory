// Registry of optional map features. Each one can be switched off by id: the plugin's settings and the
// standalone page's ?off=id,id URL parameter. Order matters for hooks that chain (positions, post passes).
import kerrSpin from './kerr-spin.js';
import crossHorizon from './cross-horizon.js';
import accretionFlares from './accretion-flares.js';
import jets from './jets.js';
import wormholes from './wormholes.js';
import hyperspace from './hyperspace.js';
import gwRipples from './gw-ripples.js';
import supernova from './supernova.js';
import loupe from './loupe.js';
import filmic from './filmic.js';
import zeroBanding from './zero-banding.js';
import focusPull from './focus-pull.js';
import irisOpen from './iris-open.js';
import starCardMorph from './star-card-morph.js';
import occultationFlash from './occultation-flash.js';
import lightEcho from './light-echo.js';
import livingType from './living-type.js';
import bigBang from './big-bang.js';
import properTimeZoom from './proper-time-zoom.js';
import stellarNurseries from './stellar-nurseries.js';
import hawkingEvaporation from './hawking-evaporation.js';
import promptSize from './prompt-size.js';
import dopplerMomentum from './doppler-momentum.js';
import sessionFlyby from './session-flyby.js';
import ambientCinema from './ambient-cinema.js';
import galaxyMerger from './galaxy-merger.js';
import resumeBeacon from './resume-beacon.js';
import openResolution from './open-resolution.js';
import sessionArcs from './session-arcs.js';
import recurringProblems from './recurring-problems.js';
import verificationDebt from './verification-debt.js';
import decisionReversals from './decision-reversals.js';
import coldProjects from './cold-projects.js';
import toolConstellations from './tool-constellations.js';
import nextBest from './next-best.js';
import circadianRing from './circadian-ring.js';
import openInfall from './open-infall.js';
import spaghettification from './spaghettification.js';
import decisionWells from './decision-wells.js';
import ghostLinks from './ghost-links.js';
import lagrangeBridges from './lagrange-bridges.js';
import namedConstellations from './named-constellations.js';
import tidalLocking from './tidal-locking.js';
import recentreGravity from './recentre-gravity.js';
import standOnStar from './stand-on-star.js';
import pulsarSonification from './pulsar-sonification.js';
import spatialScore from './spatial-score.js';
import cursorMass from './cursor-mass.js';
import magneticCursor from './magnetic-cursor.js';
import arcFlights from './arc-flights.js';
import keyboardControls from './keyboard-controls.js';
import rubberBandZoom from './rubber-band-zoom.js';
import pinchZoom from './pinch-zoom.js';
import spectralBarcode from './spectral-barcode.js';
import atlasPlate from './atlas-plate.js';
import { themeFeature, THEMES, THEME_IDS } from './themes.js';

export { THEMES, THEME_IDS };

export const FEATURES = [
  kerrSpin, crossHorizon, accretionFlares, jets, wormholes, hyperspace, gwRipples, supernova, loupe, filmic, zeroBanding, focusPull, irisOpen, starCardMorph, occultationFlash, lightEcho, livingType, bigBang, properTimeZoom, stellarNurseries, hawkingEvaporation, promptSize, dopplerMomentum, sessionFlyby, ambientCinema, galaxyMerger, resumeBeacon, openResolution, sessionArcs, recurringProblems, verificationDebt, decisionReversals, coldProjects, toolConstellations, nextBest, circadianRing, openInfall, spaghettification, decisionWells, ghostLinks, lagrangeBridges, namedConstellations, tidalLocking, recentreGravity, standOnStar, pulsarSonification, spatialScore, cursorMass, magneticCursor, arcFlights, keyboardControls, rubberBandZoom, pinchZoom, spectralBarcode, atlasPlate,
];

// Features minus the disabled ids. `only` (optional) keeps just those ids, for testing one feature.
export function pickFeatures(disabled = [], only = null, theme = 'default') {
  const off = new Set([...disabled, 'cursor-mass']);
  const picked = FEATURES.filter(f => !off.has(f.id) && (!only || only.includes(f.id)));
  const skin = themeFeature(theme);
  return skin ? [...picked, skin] : picked; // last, so its grade runs after every other post pass
}
