import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import '@/app/i18n'

import ruCommon from '@/locales/ru/common.json'
import { StatusBadge } from '@/shared/ui/status-badge'

describe('StatusBadge', () => {
  it('точка и слово, никогда только цвет', () => {
    render(<StatusBadge tone="success">{ruCommon.states.running}</StatusBadge>)
    const badge = screen
      .getByText(ruCommon.states.running)
      .closest('[data-tone]')
    expect(badge).toHaveAttribute('data-tone', 'success')
    expect(badge?.querySelector('span[aria-hidden]')).not.toBeNull()
  })

  it('все пять состояний из 12.8', () => {
    render(
      <div>
        <StatusBadge tone="success">ok</StatusBadge>
        <StatusBadge tone="running">run</StatusBadge>
        <StatusBadge tone="warning">warn</StatusBadge>
        <StatusBadge tone="danger">err</StatusBadge>
        <StatusBadge tone="neutral">off</StatusBadge>
      </div>,
    )
    expect(screen.getByText('ok').parentElement).toHaveAttribute(
      'data-tone',
      'success',
    )
    expect(screen.getByText('run').parentElement).toHaveAttribute(
      'data-tone',
      'running',
    )
    expect(screen.getByText('warn').parentElement).toHaveAttribute(
      'data-tone',
      'warning',
    )
    expect(screen.getByText('err').parentElement).toHaveAttribute(
      'data-tone',
      'danger',
    )
    expect(screen.getByText('off').parentElement).toHaveAttribute(
      'data-tone',
      'neutral',
    )
  })

  it('идущая операция — кольцо с вращающимся сектором', () => {
    render(<StatusBadge tone="running">{ruCommon.states.creating}</StatusBadge>)
    const dot = screen
      .getByText(ruCommon.states.creating)
      .parentElement?.querySelector('span[aria-hidden]')
    expect(dot).toHaveClass('animate-spin', 'border-accent')
  })

  it('плашка — пара «цвет текста + фон»', () => {
    render(
      <StatusBadge tone="success" variant="pill">
        {ruCommon.states.passed}
      </StatusBadge>,
    )
    expect(screen.getByText(ruCommon.states.passed).parentElement).toHaveClass(
      'bg-success-bg',
      'text-success',
    )
  })

  it('число при необходимости — моноширинно', () => {
    render(
      <StatusBadge tone="success" count="19 из 19">
        {ruCommon.states.passed}
      </StatusBadge>,
    )
    expect(screen.getByText('19 из 19')).toHaveClass('font-mono')
  })

  it('остановлено — контурная точка без цвета', () => {
    render(<StatusBadge tone="neutral">{ruCommon.states.stopped}</StatusBadge>)
    const dot = screen
      .getByText(ruCommon.states.stopped)
      .parentElement?.querySelector('span[aria-hidden]')
    expect(dot).toHaveClass('border-fg-muted')
    expect(dot?.className).not.toMatch(/bg-(success|warning|danger)/)
  })
})
