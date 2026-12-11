'use strict';
/**
 * queue.js — คิวงานแบบทำทีละงาน (CPU ประมวลผลได้ครั้งละไฟล์)
 * รองรับ: ตำแหน่งในคิว, ยกเลิก, ประมาณเวลาที่เหลือ
 */
const { EventEmitter } = require('events');

class JobQueue extends EventEmitter {
  /**
   * @param {(id:string, ctx:{onProgress:Function, signal:AbortSignal}) => Promise<void>} runner
   */
  constructor(runner) {
    super();
    this.runner = runner;
    this.pending = [];       // รายการ id ที่รออยู่
    this.current = null;     // { id, controller, startedAt }
    this.history = [];       // { id, seconds } ไว้คำนวณ ETA
  }

  position(id) {
    if (this.current && this.current.id === id) return 0;
    const i = this.pending.indexOf(id);
    return i < 0 ? -1 : i + (this.current ? 1 : 0);
  }

  get state() {
    return {
      running: this.current ? this.current.id : null,
      pending: [...this.pending]
    };
  }

  add(id) {
    this.pending.push(id);
    this.emit('state', this.state);
    this._tick();
  }

  cancel(id) {
    if (this.current && this.current.id === id) {
      this.current.controller.abort();
      return true;
    }
    const i = this.pending.indexOf(id);
    if (i >= 0) {
      this.pending.splice(i, 1);
      this.emit('state', this.state);
      return true;
    }
    return false;
  }

  /** ประมาณเวลาที่ต้องรอ (วินาที) จากความเร็วงานก่อนหน้า */
  etaFor(id, audioDurationSec) {
    const speed = this._speed();
    const pos = this.position(id);
    if (pos < 0) return null;
    let sec = 0;
    if (this.current && this.current.id !== id) {
      sec += Math.max(0, audioDurationSec * speed - (Date.now() - this.current.startedAt) / 1000);
    }
    sec += pos * audioDurationSec * speed;
    return Math.round(sec);
  }

  _speed() {
    if (!this.history.length) return 2.2; // ค่าเริ่มต้น: CPU ช้ากว่า realtime ~2.2 เท่า
    const total = this.history.reduce((a, h) => a + h.seconds, 0);
    const audio = this.history.reduce((a, h) => a + h.audio, 0) || 1;
    return Math.min(15, Math.max(0.5, total / audio));
  }

  recordSpeed(audioSec, elapsedSec) {
    if (audioSec > 0 && elapsedSec > 0) {
      this.history.push({ audio: audioSec, seconds: elapsedSec });
      if (this.history.length > 10) this.history.shift();
    }
  }

  async _tick() {
    if (this.current) return;
    const id = this.pending.shift();
    if (!id) {
      this.emit('state', this.state);
      return;
    }
    const controller = new AbortController();
    this.current = { id, controller, startedAt: Date.now() };
    this.emit('state', this.state);
    try {
      await this.runner(id, {
        signal: controller.signal,
        onProgress: (patch) => this.emit('progress', { id, ...patch })
      });
    } catch (err) {
      this.emit('error', { id, error: err });
    } finally {
      this.current = null;
      this.emit('state', this.state);
      setImmediate(() => this._tick());
    }
  }
}

module.exports = { JobQueue };
