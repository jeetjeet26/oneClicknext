import {load} from 'cheerio'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {expect,it} from 'vitest'
import {ReviewCard} from './ReviewCard'

it.each([['pending','Draft reply'],['draft_ready','Review reply'],['approved','Record publication'],['posted','View review']])('provides a keyboard title for %s', (response_status,action)=>{
  const review={id:'review',platform:'google',reviewer_name:'Harper',reviewer_avatar_url:null,rating:4,review_text:'Review',review_date:null,sentiment:null,is_urgent:false,response_status,topics:[]}
  const $=load(renderToStaticMarkup(createElement(ReviewCard,{review,onClick:()=>{}})))
  expect($('h4 button[data-review-id=review]').text()).toBe('Harper · '+action)
  expect($('[aria-label="4 of 5 stars"]').length).toBe(1)
})
