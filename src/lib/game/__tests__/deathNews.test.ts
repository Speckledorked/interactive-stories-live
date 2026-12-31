import { describe, it, expect } from 'vitest'
import { howTheyDied, saidToBeDead } from '../deathNews'

describe('being told of a death', () => {
  it('takes somebody saying so, by either name', () => {
    expect(saidToBeDead('Joss sets down his cup. "Marek Dunn\'s dead besides. Bring me another."', 'Marek Dunn')).toBe(true)
    expect(saidToBeDead('"The captain? We buried Dunn on Tuesday."', 'Marek Dunn')).toBe(true)
  })

  it('is not hearing their name, or hearing of some other death', () => {
    expect(saidToBeDead('"Marek Dunn has the gate." The fire is dead in the hearth.', 'Marek Dunn')).toBe(false)
    expect(saidToBeDead('"Old Pell died in the night," she says.', 'Marek Dunn')).toBe(false)
  })
})

describe('how they died', () => {
  it('leaves out anything that names somebody nobody has met', () => {
    const reason = 'Marek was killed when House Thorn beat House Ash at Ford'
    expect(howTheyDied(reason, ['The Pale Hand'])).toBe(`${reason}.`)
    expect(howTheyDied(reason, ['House Thorn'])).toBe('')
    expect(howTheyDied('Scene resolution', [])).toBe('')
  })
})
