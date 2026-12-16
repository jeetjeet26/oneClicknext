import {expect,it,vi} from 'vitest'
import {lumaPublicName} from './identity'
import {isHousingSteeringQuestion} from '@/utils/compliance/fair-housing'

it.each([['TEST - Harborlight Commons (Onboarding QA)',null],['Harborlight Commons','Harborlight Commons'],[null,null]])('uses only an eligible public name for this community',async(value,expected)=>{
  const rpc=vi.fn().mockResolvedValue({data:value,error:null})
  expect(await lumaPublicName({rpc} as never,'property')).toBe(expected)
  expect(rpc).toHaveBeenCalledWith('community_public_name',{p_property_id:'property'})
})
it('redirects suitability questions without blocking plain amenity questions',()=>{
  expect(isHousingSteeringQuestion('Is this a good area for families with kids?')).toBe(true)
  expect(isHousingSteeringQuestion('Are there playgrounds for kids?')).toBe(false)
})
