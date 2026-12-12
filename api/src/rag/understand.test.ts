import { describe, expect, it } from 'vitest';
import { parseUnderstood, worthShowing } from './understand.js';

describe('worthShowing', () => {
  it('shows a rewrite that resolved a follow-up', () => {
    expect(worthShowing('and for Mumbai?', 'What is the hotel cap per night in Mumbai?')).toBe(true);
  });
  it('hides a rewrite that only fixed spelling or translated the same words', () => {
    expect(worthShowing('plese check this file', 'Please check this file.')).toBe(false);
    expect(worthShowing('node me event loop kya hota hai?', 'What is the event loop in Node?')).toBe(false);
  });
});

describe('parseUnderstood', () => {
  it('reads the JSON the model returns, even with text around it', () => {
    expect(parseUnderstood('Sure: {"kind":"question","query":"What is question 1 in the interview guide?"}', 'start it from 1'))
      .toEqual({ kind: 'question', query: 'What is question 1 in the interview guide?' });
  });

  it('falls back to the message as typed when the reply is not JSON', () => {
    expect(parseUnderstood('I cannot do that', 'What is the fee?')).toEqual({ kind: 'question', query: 'What is the fee?' });
    expect(parseUnderstood('', 'please check this file')).toEqual({ kind: 'overview', query: 'please check this file' });
  });

  it('accepts chitchat only for messages without a real topic', () => {
    expect(parseUnderstood('{"kind":"chitchat","query":"hi"}', 'hi').kind).toBe('chitchat');
    expect(parseUnderstood('{"kind":"chitchat","query":"x"}', 'thanks, what is the notice period for termination?').kind).toBe('question');
  });

  it('treats unknown kinds as questions and keeps an empty query out', () => {
    expect(parseUnderstood('{"kind":"weird","query":""}', 'Fee?')).toEqual({ kind: 'question', query: 'Fee?' });
  });
});
