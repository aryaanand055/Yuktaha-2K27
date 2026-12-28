// Everything about this season that is not stored with an event.
export const season = {
  name: 'Yuktaha 2K27',
  // Change to something like '19 and 20 February 2027' once it is fixed.
  dates: null,
  // The same dates for search engines, such as '2027-02-19' and '2027-02-20'.
  starts: null,
  ends: null,
  about: 'Yuktaha 2K27 is the national-level technical symposium of PSG Institute of Technology and Applied Research, Coimbatore. See events, workshops and prizes, and register online.',
  // Shown above the event list. Set to null once the 2K27 list is final.
  lineupNote: 'This is last season’s line-up. The 2K27 list is being finalised, so events, fees and prizes may change.',
  email: 'yukta@psgitech.ac.in',
  college: 'PSG Institute of Technology and Applied Research',
  place: 'Neelambur, Coimbatore',
  mapUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('PSG Institute of Technology and Applied Research, Neelambur, Coimbatore')}`,
};

export const kinds = {
  flagship: { name: 'Flagship', plural: 'Flagship events' },
  technical: { name: 'Technical', plural: 'Technical events' },
  'non-technical': { name: 'Non-technical', plural: 'Non-technical events' },
  workshop: { name: 'Workshop', plural: 'Workshops' },
};
