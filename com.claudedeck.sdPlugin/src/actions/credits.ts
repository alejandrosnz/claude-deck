/**
 * Usage credits — monthly usage-credits (extra usage) keypad button.
 */

import {
  action,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
  type KeyDownEvent,
} from '@elgato/streamdeck';
import {
  registerButton,
  unregisterButton,
  toggleResetInfoForButton,
  type KeyActionLike,
} from '../poller';
import { logger } from '../log';

@action({ UUID: 'com.claudedeck.credits' })
export class CreditsAction extends SingletonAction {
  override async onWillAppear(ev: WillAppearEvent): Promise<void> {
    registerButton(ev.action.id, 'com.claudedeck.credits', ev.action as unknown as KeyActionLike);
  }

  override onWillDisappear(ev: WillDisappearEvent): void {
    unregisterButton(ev.action.id);
  }

  override onKeyDown(ev: KeyDownEvent): void {
    logger.info(`[claude-deck] onKeyDown credits id=${ev.action.id}`);
    toggleResetInfoForButton(ev.action.id);
  }
}
