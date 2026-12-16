// Fixture words for the tip moment. The shared line is six lines long on a
// phone, and `?line=short` and `?writer=long` give the other extremes.
export type Story = {
  writer: string
  firstName: string
  title: string
  before: string
  line: string
  after: string
  rest: readonly string[]
}

const params = new URLSearchParams(location.search)
const long = params.get('writer') === 'long'

export const STORY: Story = {
  writer: long
    ? 'Wolfgangalexandrovic Featherstonehaugh-Montgomerys'
    : 'Deniz Kaya',
  firstName: long ? 'Wolfgangalexandrovic' : 'Deniz',
  title: 'The Bechstein on Alma Road',
  before:
    'Most pianos are tuned when somebody hears that they are out. This one is tuned by the calendar.',
  line:
    params.get('line') === 'short'
      ? 'A piano remembers the winter.'
      : 'I tune the Bechstein at 9 Alma Road every year in the second week of February, when the Hollises’ heating has been on long enough to dry the house out and the piano has gone as flat as it is going to go.',
  after:
    'I have done this for nineteen years. Nobody in the house plays it now.',
  rest: [
    'Mrs Hollis makes tea and then leaves the room, because she once read that a tuner needs silence. It is not quite true. A tuner needs a steady noise, and the boiler is a good one.',
    'You start in the middle and work out. The middle is where people sing, so the middle is what people notice. By the time you reach the top nobody is listening, and you have to want it right for its own sake.',
    'There is a pencil mark inside the lid: 1931, and a name I cannot read. Somebody stood here before me with the same small hammer. I have never added my own.',
    'In the hall there is a photograph of a girl on the bench with her feet off the floor. I have never asked. I put the felt back, close the lid and write the date on the card.',
    'Then I play one thing, badly, all the way through. The house is dry and the sound goes right up the stairs.',
  ],
}
