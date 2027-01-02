import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { OwnWords } from '../OwnWords'

afterEach(cleanup)
const show = (props: object) => render(<OwnWords field="backstory" label="Backstory" text="" invite="Where are they from?" {...props} />)
const write = (text: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })

describe('OwnWords', () => {
  it('is only there to read for anybody else, and not at all when empty', () => {
    show({ text: 'A quiet upbringing.' })
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    expect(show({}).container.innerHTML).toBe('')
  })
  it('invites the owner to write, and keeps it', async () => {
    const onSave = vi.fn(async () => null)
    show({ onSave })
    fireEvent.click(screen.getByText('Where are they from?'))
    write(' A quiet upbringing. ')
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
    expect(onSave).toHaveBeenCalledWith('backstory', 'A quiet upbringing.')
  })
  it('puts more after what is there once it can only grow', async () => {
    const onSave = vi.fn(async () => null)
    show({ onSave, text: 'A quiet upbringing.', addOnly: true })
    fireEvent.click(screen.getByRole('button'))
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('')
    expect(screen.getByText('A quiet upbringing.')).toBeTruthy()
    write('Then the war came.')
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('backstory', 'A quiet upbringing.\n\nThen the war came.'))
  })
  it('keeps what was written when it could not be saved, and says why', async () => {
    show({ onSave: async () => 'Try again.' })
    fireEvent.click(screen.getByRole('button'))
    write('Words.')
    fireEvent.click(screen.getByText('Save'))
    await screen.findByText('Try again.')
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Words.')
  })
})
