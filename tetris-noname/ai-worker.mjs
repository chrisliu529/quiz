import { Game } from './game.mjs';
import { choosePlacement, inputForAction } from './ai.mjs';

self.onmessage = ({ data }) => {
  const game = Object.assign(Object.create(Game.prototype), data.state);
  const inputs = choosePlacement(game, 'lookahead').inputs.map(inputForAction);
  self.postMessage({ id: data.id, inputs });
};
