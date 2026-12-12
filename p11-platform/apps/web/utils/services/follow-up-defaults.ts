/** Creating message content must never enroll visitors. Activation is a separate decision. */
export function followUpDefaults(propertyId: string) {
  const defaultTemplates = [
    {
      property_id: propertyId,
      slug: 'new-lead-welcome',
      name: 'New Lead Welcome',
      channel: 'sms',
      body: "Hi {first_name}! Thanks for your interest in {property_name}. We'd love to help you find your perfect home. Reply with any questions or visit us to schedule a tour: {tour_link}",
      variables: ['first_name', 'property_name', 'tour_link'],
      is_active: true,
    },
    {
      property_id: propertyId,
      slug: 'new-lead-email',
      name: 'New Lead Email Follow-up',
      channel: 'email',
      subject: 'Welcome to {property_name}!',
      body: "Hi {first_name},\n\nThank you for your interest in {property_name}! We're excited to help you find your perfect home.\n\nWould you like to schedule a tour? You can book a time that works for you here: {tour_link}\n\nIf you have any questions, feel free to reply to this email or give us a call.\n\nBest regards,\nThe {property_name} Team",
      variables: ['first_name', 'property_name', 'tour_link'],
      is_active: true,
    },
    {
      property_id: propertyId,
      slug: 'new-lead-reminder',
      name: 'New Lead Reminder',
      channel: 'sms',
      body: 'Hi {first_name}, just following up! Still interested in touring {property_name}? Choose a time here: {tour_link}',
      variables: ['first_name', 'property_name', 'tour_link'],
      is_active: true,
    },
    {
      property_id: propertyId,
      slug: 'tour-no-show-followup',
      name: 'Tour No-Show Follow-up',
      channel: 'sms',
      body: 'Hi {first_name}, we missed you at {property_name} today! Life happens - would you like to reschedule? {tour_link}',
      variables: ['first_name', 'property_name', 'tour_link'],
      is_active: true,
    },
    {
      property_id: propertyId,
      slug: 'tour-no-show-email',
      name: 'Tour No-Show Email',
      channel: 'email',
      subject: 'We missed you at {property_name}',
      body: "Hi {first_name},\n\nWe noticed you weren't able to make your tour at {property_name} today. No worries - we understand things come up!\n\nWe'd still love to show you around. You can reschedule at a time that works better for you: {tour_link}\n\nLooking forward to meeting you!\n\nBest,\nThe {property_name} Team",
      variables: ['first_name', 'property_name', 'tour_link'],
      is_active: true,
    },
    {
      property_id: propertyId,
      slug: 'post-tour-thanks',
      name: 'Post-Tour Thank You',
      channel: 'sms',
      body: "Thanks for touring {property_name} today, {first_name}! What did you think? Any questions? We're here to help!",
      variables: ['first_name', 'property_name'],
      is_active: true,
    },
    {
      property_id: propertyId,
      slug: 'post-tour-application',
      name: 'Post-Tour Application Reminder',
      channel: 'email',
      subject: 'Your next steps at {property_name}',
      body: "Hi {first_name},\n\nIt was great meeting you at {property_name}! We hope you loved what you saw.\n\nIf you're ready to make {property_name} your new home, please reply to discuss next steps. We're here if you have any questions!\n\nBest regards,\nThe {property_name} Team",
      variables: ['first_name', 'property_name'],
      is_active: true,
    },
  ]

  const defaultWorkflows = [
    {
      property_id: propertyId,
      name: 'New Lead Nurture',
      description: 'Automated follow-up sequence for new leads',
      trigger_on: 'lead_created',
      steps: [
        { id: 0, delay_hours: 0.083, action: 'sms', template_slug: 'new-lead-welcome' },
        { id: 1, delay_hours: 24, action: 'email', template_slug: 'new-lead-email' },
        { id: 2, delay_hours: 48, action: 'sms', template_slug: 'new-lead-reminder' },
      ],
      exit_conditions: ['tour_booked', 'leased', 'lost'],
      is_active: false,
    },
    {
      property_id: propertyId,
      name: 'Tour No-Show Recovery',
      description: 'Re-engage leads who missed their scheduled tour',
      trigger_on: 'tour_no_show',
      steps: [
        { id: 0, delay_hours: 2, action: 'sms', template_slug: 'tour-no-show-followup' },
        { id: 1, delay_hours: 24, action: 'email', template_slug: 'tour-no-show-email' },
      ],
      exit_conditions: ['tour_booked', 'leased', 'lost'],
      is_active: false,
    },
    {
      property_id: propertyId,
      name: 'Post-Tour Follow-Up',
      description: 'Nurture leads after they complete a tour',
      trigger_on: 'tour_completed',
      steps: [
        { id: 0, delay_hours: 4, action: 'sms', template_slug: 'post-tour-thanks' },
        { id: 1, delay_hours: 48, action: 'email', template_slug: 'post-tour-application' },
      ],
      exit_conditions: ['leased', 'lost'],
      is_active: false,
    },
  ]

  return { templates: defaultTemplates, workflows: defaultWorkflows }
}
